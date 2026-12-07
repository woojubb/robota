import { ExecutorBusyError, type IRunDispatcher } from '../../application/ports.js';
import { EXECUTOR_DISPATCH_PATH } from '../../contracts/internal.js';
import type { IRunRef } from '../../domain/records.js';

/** The executor is another service: dispatch resolves when it accepted the run. */
export class HttpDispatcher implements IRunDispatcher {
  constructor(
    private readonly executorUrl: string,
    private readonly token: string,
    private readonly doFetch: typeof fetch = (input, init) => fetch(input, init),
    private readonly timeoutMs = 30_000,
  ) {}

  async dispatch(ref: IRunRef): Promise<void> {
    const response = await this.doFetch(new URL(EXECUTOR_DISPATCH_PATH, this.executorUrl), {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(ref),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    // 503 is an executor that cannot take runs now (draining, or starting); the run waits for a sweep.
    if (response.status === 503) throw new ExecutorBusyError();
    if (!response.ok) throw new Error(`The executor refused the run with ${response.status}`);
  }
}
