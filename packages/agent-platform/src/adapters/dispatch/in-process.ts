import type { IRunDispatcher } from '../../application/ports.js';
import type { RunWorker } from '../../application/run-worker.js';
import type { IRunRef } from '../../domain/records.js';

/** The executor lives in this process: local runs, and tests. */
export class InProcessDispatcher implements IRunDispatcher {
  constructor(private readonly worker: RunWorker) {}

  dispatch(ref: IRunRef): void {
    void this.worker.runOnce(ref).catch(() => undefined);
  }
}
