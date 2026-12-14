import type { IMCPHttpEgress } from '@robota-sdk/agent-mcp';
import {
  callProvider,
  PROVIDER_CALL_EVENTS,
  readProviderCallObservation,
  type IAIProvider,
  type IToolSchema,
  type TProviderCallObservation,
  type TUniversalMessage,
} from '@robota-sdk/agent-core';
import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';

import {
  ExecutionError,
  type ICapabilityExecutor,
  type IExecutionContext,
  type TExecutionOutcome,
} from '@robota-sdk/agent-platform';

import { runAgentSegment, type TLoopMessage, type TModelCall } from './agent-loop.js';
import { resolveMcpConnections } from './mcp-connection.js';
import { watchConsent } from './consent.js';
import { egressFetch } from './egress-fetch.js';
import { connectMcpServers } from './mcp-tools.js';
import { AGENT_RUN, type IAgentRunResult, type IAgentRunRunRequest } from './agent-run.js';
import type { IRobotaAgentTurnConfig } from './robota-executor.js';

const DEFAULT_INSTRUCTIONS =
  'You are a helpful agent. Use the tools you are given when they help, and answer plainly when you are done.';
const DEFAULT_OUTPUT_TOKENS = 1_024;

export interface IRobotaAgentRunConfig extends IRobotaAgentTurnConfig {
  /**
   * The network MCP servers are reached through, judged per destination. A Node host passes
   * `createNodeHttpEgress` from `@robota-sdk/agent-mcp/node`, which refuses loopback, private and
   * link-local addresses. Without it, a run that names MCP servers fails instead of connecting.
   */
  mcpEgress?: () => IMCPHttpEgress;
}

/**
 * `agent.run@1` on a Robota provider. The loop keeps the conversation itself as plain JSON, so a run can
 * stop for its caller's tool results and resume on any executor; the credential stays here. The run's
 * MCP servers are connected for each segment through the host's egress.
 */
export class RobotaAgentRun implements ICapabilityExecutor<IAgentRunRunRequest, IAgentRunResult> {
  readonly capability = AGENT_RUN;

  constructor(private readonly config: IRobotaAgentRunConfig) {}

  isAvailable(): boolean {
    return (
      this.config.createProvider !== undefined ||
      (typeof this.config.apiKey === 'string' && this.config.apiKey.length > 0)
    );
  }

  async execute(
    request: IAgentRunRunRequest,
    signal: AbortSignal,
    context: IExecutionContext,
  ): Promise<TExecutionOutcome<IAgentRunResult>> {
    if (!this.isAvailable())
      throw new ExecutionError('unavailable', 'No provider credential is configured');
    const provider =
      this.config.createProvider?.(request.model) ??
      new OpenAIProvider({
        apiKey: this.config.apiKey,
        defaultModel: request.model,
        ...(this.config.baseURL !== undefined ? { baseURL: this.config.baseURL } : {}),
        apiSurface: 'chat-completions',
        timeout: this.config.timeoutMs ?? 120_000,
      });
    // A run admitted before connections existed has none; it resumes like any other.
    const connections = request.connections ?? [];
    if (request.mcpServers.length === 0 && connections.length === 0)
      return runAgentSegment(request, context, modelCall(provider, request), signal);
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
      return await runAgentSegment(request, context, modelCall(provider, request), signal, hosted);
    } finally {
      await hosted.close();
    }
  }
}

function modelCall(provider: IAIProvider, request: IAgentRunRunRequest): TModelCall {
  const system = request.instructions ?? DEFAULT_INSTRUCTIONS;
  let round = 0;
  return async (messages, options) => {
    const tools: IToolSchema[] = options.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters as unknown as IToolSchema['parameters'],
    }));
    let observation: TProviderCallObservation | undefined;
    // Every model call goes through the one call path, and its units are what the adapter attested.
    const reply = await callProvider(
      {
        source: { kind: 'round', round: (round += 1) },
        signal: options.signal,
        route: () => ({ providerId: provider.name, modelId: request.model }),
        emit: (event, data) => {
          if (event === PROVIDER_CALL_EVENTS.COMPLETED)
            observation = readProviderCallObservation(data);
        },
      },
      (call) =>
        call.invoke(
          (outgoing, chatOptions) => provider.chat(outgoing, chatOptions),
          [message({ role: 'system', content: system }), ...messages.map(message)],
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
    // Counts the adapter did not attest are not units: the call reports none, so the run's usage is unknown.
    const attested =
      observation?.kind === 'call' &&
      observation.disposition === 'invoked' &&
      observation.usage.provenance === 'complete'
        ? observation.usage
        : undefined;
    return {
      content: typeof reply.content === 'string' && reply.content !== '' ? reply.content : null,
      toolCalls,
      ...(attested
        ? {
            usage: {
              promptTokens: attested.promptTokens,
              completionTokens: attested.completionTokens,
            },
          }
        : {}),
    };
  };
}

/** A loop message as the provider layer takes it. */
function message(entry: TLoopMessage | { role: 'system'; content: string }): TUniversalMessage {
  const base = { id: crypto.randomUUID(), timestamp: new Date(), state: 'complete' as const };
  switch (entry.role) {
    case 'system':
      return { ...base, role: 'system', content: entry.content };
    case 'user':
      return { ...base, role: 'user', content: entry.content };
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
      };
  }
}
