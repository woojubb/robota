import { UNKNOWN_USAGE } from '../domain/run.js';
import type { IRunRef } from '../domain/records.js';
import type { IRunExecution } from './faces.js';
import { ExecutionError, type ICapabilityExecutor } from './ports.js';

export interface IRunWorkerConfig {
  owner: string;
  /** How long a claim lasts without a heartbeat; an executor that stops beating loses its run. */
  leaseMs: number;
  heartbeatMs: number;
}

/**
 * Executes the runs it is handed: claim, execute while keeping the lease, settle. The heartbeat also
 * carries cancellation, because a cancel request is only visible on the run record.
 */
export class RunWorker {
  constructor(
    private readonly execution: IRunExecution,
    private readonly executors: ICapabilityExecutor[],
    private readonly config: IRunWorkerConfig,
  ) {}

  async runOnce(ref: IRunRef): Promise<void> {
    const { owner, leaseMs, heartbeatMs } = this.config;
    const run = await this.execution.claim(ref, owner, leaseMs);
    if (!run) return;
    const executor = this.executors.find((candidate) => candidate.capability === run.capability);
    if (!executor) {
      await this.execution.settle(ref, owner, {
        status: 'failed',
        error: { code: 'capability_unavailable', message: 'No executor serves this capability' },
      });
      return;
    }
    const controller = new AbortController();
    let lost = false;
    let cancelled = false;
    const beat = setInterval(() => {
      void this.execution
        .heartbeat(ref, owner, leaseMs)
        .then((current) => {
          if (!current) {
            lost = true;
            controller.abort();
          } else if (current.cancelRequested) {
            cancelled = true;
            controller.abort();
          }
        })
        .catch(() => undefined);
    }, heartbeatMs);
    try {
      const outcome = await executor.execute(run.request, controller.signal);
      if (lost) return;
      await this.execution.settle(ref, owner, { status: 'succeeded', ...outcome });
    } catch (error) {
      if (lost) return;
      const stopped = cancelled || (error instanceof ExecutionError && error.code === 'cancelled');
      await this.execution.settle(ref, owner, {
        status: stopped ? 'cancelled' : 'failed',
        ...(stopped ? {} : { error: describe(error) }),
        // What the executor reports as already spent stays metered; a failure that cannot say is unknown.
        usage: (error instanceof ExecutionError && error.usage) || UNKNOWN_USAGE,
      });
    } finally {
      clearInterval(beat);
    }
  }
}

function describe(error: unknown): { code: string; message: string } {
  if (error instanceof ExecutionError) return { code: error.code, message: error.message };
  return { code: 'failed', message: 'The run failed' };
}
