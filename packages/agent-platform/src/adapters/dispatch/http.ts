import type { IRunDispatcher } from '../../application/ports.js';
import { EXECUTOR_DISPATCH_PATH } from '../../contracts/internal.js';
import type { IRunRef } from '../../domain/records.js';

/** The executor is another service; the request stays open until the run settles. */
export class HttpDispatcher implements IRunDispatcher {
  constructor(
    private readonly executorUrl: string,
    private readonly internalToken: string,
    private readonly timeoutMs = 600_000,
  ) {}

  dispatch(ref: IRunRef): void {
    void this.post(ref);
  }

  private async post(ref: IRunRef): Promise<void> {
    try {
      await fetch(new URL(EXECUTOR_DISPATCH_PATH, this.executorUrl), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.internalToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(ref),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // Recovery dispatches again whatever stays queued.
    }
  }
}
