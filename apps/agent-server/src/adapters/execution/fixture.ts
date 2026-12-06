import {
  AGENT_TURN,
  type IAgentTurnRequest,
  type IAgentTurnResult,
} from '../../contracts/index.js';
import { ExecutionError, type ICapabilityExecutor } from '../../application/ports.js';

/** A deterministic agent turn for local runs and tests: it echoes the input and reports estimated tokens. */
export class FixtureAgentTurn implements ICapabilityExecutor {
  readonly capability = AGENT_TURN;

  constructor(private readonly delayMs = 0) {}

  isAvailable(): boolean {
    return true;
  }

  async execute(request: unknown, signal: AbortSignal) {
    const { input } = request as IAgentTurnRequest;
    if (this.delayMs > 0) await sleep(this.delayMs, signal);
    if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
    if (input.includes('[fixture:fail]'))
      throw new ExecutionError('execution_failed', 'The fixture was asked to fail');
    const output = `echo: ${input}`;
    const promptTokens = Math.ceil(input.length / 4);
    const completionTokens = Math.ceil(output.length / 4);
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
