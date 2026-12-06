import type { IRunRef } from '../platform/records.js';
import type { IRunDispatcher, RunWorker } from './worker.js';

/** The worker lives in this process: used locally and by a single deployment unit that runs both roles. */
export class InProcessDispatcher implements IRunDispatcher {
  constructor(private readonly worker: RunWorker) {}

  dispatch(ref: IRunRef): void {
    void this.worker.runOnce(ref).catch(() => undefined);
  }

  sweep(): void {
    void this.worker.recover(this).catch(() => undefined);
  }
}

/** The worker is another deployment unit: the request stays open until the run settles. */
export class HttpDispatcher implements IRunDispatcher {
  constructor(
    private readonly workerUrl: string,
    private readonly internalToken: string,
    private readonly timeoutMs = 600_000,
  ) {}

  dispatch(ref: IRunRef): void {
    void this.post('/internal/runs/dispatch', ref);
  }

  sweep(): void {
    void this.post('/internal/recover', {});
  }

  private async post(path: string, body: unknown): Promise<void> {
    try {
      await fetch(new URL(path, this.workerUrl), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.internalToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // The sweep re-dispatches whatever stays queued.
    }
  }
}
