import { ExecutionError, type ICapabilityExecutor } from '@robota-sdk/agent-platform';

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
