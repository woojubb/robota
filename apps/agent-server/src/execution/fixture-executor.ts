import type { IExecutionRequest, IExecutionResult, IRunExecutor } from './types.js';
import { ExecutionError } from './types.js';

/** A deterministic executor for local runs and tests: it echoes the input and reports estimated usage. */
export class FixtureExecutor implements IRunExecutor {
  readonly kind = 'fixture';

  constructor(private readonly delayMs = 0) {}

  isAvailable(): boolean {
    return true;
  }

  async execute(request: IExecutionRequest, signal: AbortSignal): Promise<IExecutionResult> {
    if (this.delayMs > 0) await sleep(this.delayMs, signal);
    if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
    if (request.input.includes('[fixture:fail]')) {
      throw new ExecutionError('execution_failed', 'The fixture was asked to fail');
    }
    const output = `echo: ${request.input}`;
    return {
      output,
      usage: {
        promptTokens: Math.ceil(request.input.length / 4),
        completionTokens: Math.ceil(output.length / 4),
        status: 'reported',
      },
    };
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
