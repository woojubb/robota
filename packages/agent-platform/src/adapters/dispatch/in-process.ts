import type { IRunDispatcher, TReportError } from '../../application/ports.js';
import type { RunWorker } from '../../application/run-worker.js';
import type { IRunRef } from '../../domain/records.js';

/** The executor lives in this long-running process: accepted at once, executed in the background. */
export class InProcessDispatcher implements IRunDispatcher {
  constructor(
    private readonly worker: RunWorker,
    private readonly report?: TReportError,
  ) {}

  async dispatch(ref: IRunRef): Promise<void> {
    void this.worker.runOnce(ref).catch((error: unknown) => this.report?.(error, 'run'));
  }
}
