import {
  ExecutionError,
  type ICapabilityExecutor,
  type IExecutionContext,
  type IUsage,
  type TExecutionOutcome,
} from '@robota-sdk/agent-platform';

import { runAgentSegment, type TModelCall } from './agent-loop.js';
import { AGENT_RUN, type IAgentRunResult, type IAgentRunRunRequest } from './agent-run.js';
import { AGENT_TURN, type IAgentTurnResult, type IAgentTurnRunRequest } from './agent-turn.js';

/** A deterministic agent turn for local runs and tests: it echoes the input and reports estimated tokens. */
export class FixtureAgentTurn implements ICapabilityExecutor<
  IAgentTurnRunRequest,
  IAgentTurnResult
> {
  readonly capability = AGENT_TURN;

  constructor(private readonly delayMs = 0) {}

  isAvailable(): boolean {
    return true;
  }

  async execute({ input }: IAgentTurnRunRequest, signal: AbortSignal) {
    const output = `echo: ${input}`;
    const promptTokens = Math.ceil(input.length / 4);
    const completionTokens = Math.ceil(output.length / 4);
    if (this.delayMs > 0) await sleep(this.delayMs, signal);
    if (signal.aborted) {
      // The prompt was already sent when the stop arrived, so its tokens are spent.
      throw new ExecutionError('cancelled', 'The run was cancelled', {
        usage: { units: promptTokens, detail: { promptTokens }, status: 'reported' },
      });
    }
    if (input.includes('[fixture:fail]')) {
      throw new ExecutionError('failed', 'The fixture was asked to fail');
    }
    const result: IAgentTurnResult = { output };
    return {
      result,
      usage: {
        units: promptTokens + completionTokens,
        detail: { promptTokens, completionTokens },
        status: 'reported' as const,
      },
    };
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });
}

/**
 * A deterministic agent for local runs and tests. With tools offered it calls the first one with the
 * input as `query`, then answers with what the tool returned; without tools it echoes the input. Tokens
 * are estimated from characters.
 */
export class FixtureAgentRun implements ICapabilityExecutor<IAgentRunRunRequest, IAgentRunResult> {
  readonly capability = AGENT_RUN;

  constructor(private readonly delayMs = 0) {}

  isAvailable(): boolean {
    return true;
  }

  execute(
    request: IAgentRunRunRequest,
    signal: AbortSignal,
    context: IExecutionContext,
  ): Promise<TExecutionOutcome<IAgentRunResult>> {
    const callModel: TModelCall = async (messages, options) => {
      if (this.delayMs > 0) await sleep(this.delayMs, signal);
      const last = messages.at(-1);
      const tool = request.tools[0];
      const prompt = messages.map((message) => message.content ?? '').join(' ');
      const usage = (reply: string): IUsage => {
        const promptTokens = Math.ceil(prompt.length / 4);
        const completionTokens = Math.ceil(reply.length / 4);
        const units = promptTokens + completionTokens;
        return { units, detail: { promptTokens, completionTokens }, status: 'reported' };
      };
      if (last?.role === 'user' && options.tools.length > 0 && tool) {
        return {
          content: `Looking that up with ${tool.name}.`,
          toolCalls: [
            {
              id: `call_${messages.length}`,
              name: tool.name,
              arguments: JSON.stringify({ query: last.content }),
            },
          ],
          usage: usage(tool.name),
        };
      }
      const reply =
        last?.role === 'tool'
          ? `${last.name} says: ${last.content}`
          : `echo: ${last?.content ?? ''}`;
      return { content: reply, toolCalls: [], usage: usage(reply) };
    };
    return runAgentSegment(request, context, callModel, signal);
  }
}
