import type { IRunError } from '../contracts/index.js';
import type { IRunRef } from '../domain/records.js';
import { UNKNOWN_USAGE } from '../domain/run.js';
import { ExecutionError, type ICapabilityExecutor, type TReportError } from './ports.js';
import type { IRunExecution } from './services.js';

export interface IRunWorkerConfig {
  owner: string;
  /** How long a claim lasts without a heartbeat; an executor that stops beating loses its run. */
  leaseMs: number;
  heartbeatMs: number;
  report?: TReportError;
}

/**
 * Executes the runs it is handed: claim, execute while keeping the lease, settle. The heartbeat also
 * carries cancellation, because a cancel request is only visible on the run record.
 */
export class RunWorker {
  private readonly executors = new Map<string, ICapabilityExecutor<never, unknown>>();

  constructor(
    private readonly execution: IRunExecution,
    executors: readonly ICapabilityExecutor<never, unknown>[],
    private readonly config: IRunWorkerConfig,
  ) {
    for (const executor of executors) this.executors.set(executor.capability, executor);
  }

  async runOnce(ref: IRunRef): Promise<void> {
    const { owner, leaseMs, heartbeatMs } = this.config;
    const run = await this.execution.claim(ref, owner, leaseMs);
    if (!run) return;
    const executor = this.executors.get(run.capability);
    if (!executor) {
      await this.execution.settle(ref, owner, {
        status: 'failed',
        error: { code: 'unavailable', message: 'No executor here serves this capability' },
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
        .catch((error: unknown) => this.config.report?.(error, 'heartbeat'));
    }, heartbeatMs);
    try {
      // The request was normalized by this run's own capability, so it is the type its executor takes.
      const outcome = await executor.execute(run.request as never, controller.signal);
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

function describe(error: unknown): IRunError {
  if (error instanceof ExecutionError) {
    return {
      code: error.code === 'unavailable' ? 'unavailable' : 'failed',
      message: error.message,
      ...(error.reason ? { reason: error.reason } : {}),
    };
  }
  return { code: 'failed', message: 'The run failed' };
}
