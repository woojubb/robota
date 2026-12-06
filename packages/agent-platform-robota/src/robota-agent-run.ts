import {
  readTokenUsageFromMessage,
  type IAIProvider,
  type IToolSchema,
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
import { AGENT_RUN, type IAgentRunResult, type IAgentRunRunRequest } from './agent-run.js';
import type { IRobotaAgentTurnConfig } from './robota-executor.js';

const DEFAULT_INSTRUCTIONS =
  'You are a helpful agent. Use the tools you are given when they help, and answer plainly when you are done.';
const DEFAULT_OUTPUT_TOKENS = 1_024;

/**
 * `agent.run@1` on a Robota provider. The loop keeps the conversation itself as plain JSON, so a run can
 * stop for its caller's tool results and resume on any executor; the credential stays here.
 */
export class RobotaAgentRun implements ICapabilityExecutor<IAgentRunRunRequest, IAgentRunResult> {
  readonly capability = AGENT_RUN;

  constructor(private readonly config: IRobotaAgentTurnConfig) {}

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
    return runAgentSegment(request, context, modelCall(provider, request), signal);
  }
}

function modelCall(provider: IAIProvider, request: IAgentRunRunRequest): TModelCall {
  const tools: IToolSchema[] = request.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters as unknown as IToolSchema['parameters'],
  }));
  const system = request.instructions ?? DEFAULT_INSTRUCTIONS;
  return async (messages, options) => {
    const reply = await provider.chat(
      [message({ role: 'system', content: system }), ...messages.map(message)],
      {
        model: request.model,
        maxTokens: request.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
        signal: options.signal,
        ...(options.tools ? { tools } : {}),
      },
    );
    const toolCalls =
      reply.role === 'assistant'
        ? (reply.toolCalls ?? []).map((call) => ({
            id: call.id,
            name: call.function.name,
            arguments: call.function.arguments,
          }))
        : [];
    const usage = readTokenUsageFromMessage(reply);
    return {
      content: typeof reply.content === 'string' && reply.content !== '' ? reply.content : null,
      toolCalls,
      ...(usage
        ? { usage: { promptTokens: usage.inputTokens, completionTokens: usage.outputTokens } }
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
