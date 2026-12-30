import type { IMCPHttpEgress } from '@robota-sdk/agent-mcp';
import {
  PROVIDER_CALL_EVENTS,
  callProvider,
  type IAIProvider,
  type IToolSchema,
  type TProviderCallObservation,
  type TUniversalMessage,
} from '@robota-sdk/agent-core';

import {
  ExecutionError,
  type ICapabilityExecutor,
  type IExecutionContext,
  type TExecutionOutcome,
} from '@robota-sdk/agent-platform';

import {
  DEFAULT_RUN_INSTRUCTIONS,
  runAgentSegment,
  type TLoopMessage,
  type TModelCall,
} from './agent-loop.js';
import { checkedProjectWebLimits, type IProjectWebLimits } from './agent-profile.js';
import { checkProjectWeb } from './project-web-execution.js';
import { resolveMcpConnections } from './mcp-connection.js';
import { watchConsent } from './consent.js';
import { egressFetch } from './egress-fetch.js';
import { connectMcpServers, type IHostedTools } from './mcp-tools.js';
import { reachedLengthBound } from './length-bound.js';
import { callsUsage } from './model-usage.js';
import { AGENT_RUN, type IAgentRunResult, type IAgentRunRunRequest } from './agent-run.js';
import type { IRobotaAgentTurnConfig } from './robota-executor.js';
import { DEFAULT_OUTPUT_TOKENS } from './unstated-use.js';
import type { IWebAccess, IWeatherAccess } from './web-access.js';

export interface IRobotaAgentRunConfig extends IRobotaAgentTurnConfig, IWeatherAccess {
  /**
   * The network MCP servers are reached through, judged per destination. A Node host passes
   * `createNodeHttpEgress` from `@robota-sdk/agent-mcp/node`, which refuses loopback, private and
   * link-local addresses. Without it, a run that names MCP servers fails instead of connecting.
   */
  mcpEgress?: () => IMCPHttpEgress;
  /** How a run with `web` searches and reads pages. Without it, such a run fails before it begins. */
  web?: IWebAccess;
  /** Can be turned off independently of operator access while member runs are pending. */
  projectWeb?: IProjectWebLimits;
}

/**
 * `agent.run@1` on a Robota provider. The loop keeps the conversation itself as plain JSON, so a run can
 * stop for its caller's tool results and resume on any executor; the credential stays here. The run's
 * MCP servers are connected for each segment through the host's egress.
 */
export class RobotaAgentRun implements ICapabilityExecutor<IAgentRunRunRequest, IAgentRunResult> {
  readonly capability = AGENT_RUN;

  private readonly projectWeb?: IProjectWebLimits;

  constructor(private readonly config: IRobotaAgentRunConfig) {
    this.projectWeb = checkedProjectWebLimits(config.projectWeb);
  }

  isAvailable(): boolean {
    return this.config.createProvider !== undefined;
  }

  async execute(
    request: IAgentRunRunRequest,
    signal: AbortSignal,
    context: IExecutionContext,
  ): Promise<TExecutionOutcome<IAgentRunResult>> {
    if (request.projectWeb) {
      if (!this.projectWeb)
        throw new ExecutionError('unavailable', 'Project web access is disabled', {
          reason: 'agent.run/web-unsupported',
        });
      // MCP setup may use the network before the loop rechecks consent for the model.
      if (request.mcpServers.length || request.connections?.length)
        await checkProjectWeb(request.projectWeb, this.projectWeb, context, signal);
    }
    const provider = this.config.createProvider?.(request.model);
    if (!provider) throw new ExecutionError('unavailable', 'No provider credential is configured');
    const { forecast, observation } = this.config;
    let selected = request;
    let web = this.config.web;
    if (request.web?.browserHost) {
      if (request.web.browserHost !== 'test' || !web?.testBrowser || request.projectWeb)
        throw new ExecutionError('unavailable', 'The selected browser is unavailable', {
          reason: 'agent.run/web-unsupported',
        });
      // The stored request and shared provider stay immutable across concurrent runs.
      web = { ...web, browser: web.testBrowser };
      selected = { ...request, web: { ...request.web, browser: true } };
    }
    if (request.builtins?.weather && !forecast && !observation)
      throw new ExecutionError('unavailable', 'This executor cannot look up city weather');
    if (request.web && !web)
      throw new ExecutionError('unavailable', 'This executor cannot look things up on the web', {
        reason: 'agent.run/web-unsupported',
      });
    const run = (hosted?: IHostedTools) =>
      runAgentSegment(selected, context, modelCall(provider, selected), signal, hosted, web, {
        forecast,
        observation,
        projectWeb: this.projectWeb,
        supply: this.config.supply,
      });
    // A run admitted before connections existed has none; it resumes like any other.
    const connections = request.connections ?? [];
    if (request.mcpServers.length === 0 && connections.length === 0) return run();
    if (!this.config.mcpEgress)
      throw new ExecutionError('unavailable', 'This executor cannot reach MCP servers', {
        reason: 'agent.run/mcp-unsupported',
      });
    const granted = new Map<string, string>();
    const servers = [
      ...request.mcpServers,
      ...(await resolveMcpConnections(
        connections,
        context,
        this.config.mcpEgress ? egressFetch(this.config.mcpEgress) : undefined,
        granted,
      )),
    ];
    const consent = watchConsent(context, granted);
    let connected;
    try {
      connected = await connectMcpServers(
        servers,
        this.config.mcpEgress(),
        signal,
        context.run,
        (server, scope) => consent.onScopeChallenge(server, scope),
      );
    } catch (error) {
      throw (await consent.failure()) ?? error;
    }
    const hosted = consent.wrap(connected);
    try {
      return await run(hosted);
    } finally {
      await hosted.close();
    }
  }
}

function modelCall(provider: IAIProvider, request: IAgentRunRunRequest): TModelCall {
  const system = request.instructions ?? DEFAULT_RUN_INSTRUCTIONS;
  let round = 0;
  return async (messages, options) => {
    const { observation } = options;
    const tools: IToolSchema[] = options.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters as unknown as IToolSchema['parameters'],
    }));
    // Every model call goes through the one call path, and its usage is what the adapter stated.
    const calls: TProviderCallObservation[] = [];
    const { reply, settled } = await callProvider(
      {
        source: { kind: 'round', round: (round += 1) },
        signal: options.signal,
        route: () => ({ providerId: provider.name, modelId: request.model }),
        emit: (event, data) => {
          if (event === PROVIDER_CALL_EVENTS.COMPLETED)
            calls.push(data as unknown as TProviderCallObservation);
        },
      },
      (call) =>
        call.invoke(
          (outgoing, chatOptions) => provider.chat(outgoing, chatOptions),
          [
            message({ role: 'system', content: system }),
            ...messages.map((entry) => {
              if (entry === observation?.message) return message(entry, observation.jpeg);
              const prior = observation?.beforeClick;
              return message(entry, entry === prior?.message ? prior.jpeg : undefined);
            }),
          ],
          {
            model: request.model,
            maxTokens: request.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
            signal: options.signal,
            ...(tools.length > 0 ? { tools } : {}),
          },
        ),
    );
    const toolCalls =
      reply.role === 'assistant'
        ? (reply.toolCalls ?? []).map((call) => ({
            id: call.id,
            name: call.function.name,
            arguments: call.function.arguments,
          }))
        : [];
    // The call is observed once its charge is final.
    await settled;
    return {
      content: typeof reply.content === 'string' && reply.content !== '' ? reply.content : null,
      toolCalls,
      usage: callsUsage(calls, options.supply),
      cut: reachedLengthBound(reply),
    };
  };
}

/** A loop message as the provider layer takes it. */
function message(
  entry: TLoopMessage | { role: 'system'; content: string },
  jpeg?: string,
): TUniversalMessage {
  const base = { id: crypto.randomUUID(), timestamp: new Date(), state: 'complete' as const };
  const image = jpeg
    ? { type: 'image_inline' as const, mimeType: 'image/jpeg', data: jpeg }
    : undefined;
  switch (entry.role) {
    case 'system':
      return { ...base, role: 'system', content: entry.content };
    case 'user':
      return {
        ...base,
        role: 'user',
        content: entry.content,
        ...(image ? { parts: [{ type: 'text', text: entry.content }, image] } : {}),
      };
    case 'assistant':
      return {
        ...base,
        role: 'assistant',
        content: entry.content,
        ...(entry.toolCalls && entry.toolCalls.length > 0
          ? {
              toolCalls: entry.toolCalls.map((call) => ({
                id: call.id,
                type: 'function' as const,
                function: { name: call.name, arguments: call.arguments },
              })),
            }
          : {}),
      };
    case 'tool':
      return {
        ...base,
        role: 'tool',
        content: entry.content,
        toolCallId: entry.toolCallId,
        name: entry.name,
        ...(image ? { parts: [image] } : {}),
      };
  }
}
