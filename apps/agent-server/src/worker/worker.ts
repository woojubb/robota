import type { IRunExecutor } from '../execution/types.js';
import { ExecutionError } from '../execution/types.js';
import type { IRunRef } from '../platform/records.js';
import type { IPlatformStore } from '../platform/store.js';

export interface IRunDispatcher {
  /** Hand a queued run to a worker. Never throws; a lost dispatch is recovered by the sweep. */
  dispatch(ref: IRunRef): void;
  /** Ask the worker side to recover lost and interrupted runs. Never throws. */
  sweep(): void;
}

export interface IWorkerConfig {
  owner: string;
  leaseMs: number;
  /** A queued run older than this was probably never dispatched and is dispatched again. */
  redispatchAfterMs: number;
  now?: () => Date;
}

export interface IRecoverySummary {
  redispatched: number;
  interrupted: number;
}

/**
 * Claims queued runs, executes them and settles them. A run is executed at most once: a worker that
 * dies mid-run leaves a lease that expires, and the sweep then settles the run as interrupted rather
 * than starting a second paid attempt.
 */
export class RunWorker {
  private readonly now: () => Date;
  private readonly controllers = new Map<string, AbortController>();

  constructor(
    private readonly store: IPlatformStore,
    private readonly executor: IRunExecutor,
    private readonly config: IWorkerConfig,
  ) {
    this.now = config.now ?? (() => new Date());
  }

  async runOnce(ref: IRunRef): Promise<void> {
    const startedAt = this.now();
    const claimed = await this.store.claimRun(
      ref,
      this.config.owner,
      startedAt.toISOString(),
      new Date(startedAt.getTime() + this.config.leaseMs).toISOString(),
    );
    if (!claimed) return;
    const controller = new AbortController();
    const key = `${ref.projectId}/${ref.runId}`;
    this.controllers.set(key, controller);
    // The lease must outlast the longest execution (the provider timeout), so it is configured, not extended.
    try {
      const result = await this.executor.execute(
        {
          input: claimed.input,
          ...(claimed.instructions !== undefined ? { instructions: claimed.instructions } : {}),
          model: claimed.model,
          ...(claimed.maxOutputTokens !== undefined
            ? { maxOutputTokens: claimed.maxOutputTokens }
            : {}),
        },
        controller.signal,
      );
      await this.store.settleRun(ref, this.config.owner, {
        status: 'succeeded',
        finishedAt: this.now().toISOString(),
        output: result.output,
        usage: result.usage,
      });
    } catch (error) {
      const cancelled = error instanceof ExecutionError && error.code === 'cancelled';
      await this.store.settleRun(ref, this.config.owner, {
        status: cancelled ? 'cancelled' : 'failed',
        finishedAt: this.now().toISOString(),
        ...(cancelled ? {} : { error: describe(error) }),
        // A failed provider call may still have been billed upstream; the amount is not known here.
        usage: { promptTokens: 0, completionTokens: 0, status: 'unknown' },
      });
    } finally {
      this.controllers.delete(key);
    }
  }

  /** Stop a run that is executing in this process; other workers see the cancel flag on settlement. */
  abortLocal(ref: IRunRef): void {
    this.controllers.get(`${ref.projectId}/${ref.runId}`)?.abort();
  }

  /** Dispatch lost queued runs again and settle runs whose worker disappeared. */
  async recover(dispatcher: IRunDispatcher, limit = 50): Promise<IRecoverySummary> {
    const now = this.now();
    const { queued, expired } = await this.store.findStuckRuns(
      now.toISOString(),
      new Date(now.getTime() - this.config.redispatchAfterMs).toISOString(),
      limit,
    );
    for (const ref of queued) dispatcher.dispatch(ref);
    let interrupted = 0;
    for (const ref of expired) {
      const settled = await this.store.settleRun(ref, undefined, {
        status: 'failed',
        finishedAt: this.now().toISOString(),
        error: {
          code: 'interrupted',
          message: 'The worker stopped before this run finished; submit a new run to retry',
        },
        usage: { promptTokens: 0, completionTokens: 0, status: 'unknown' },
      });
      if (settled) interrupted += 1;
    }
    return { redispatched: queued.length, interrupted };
  }
}

function describe(error: unknown): { code: string; message: string } {
  if (error instanceof ExecutionError) return { code: error.code, message: error.message };
  return { code: 'execution_failed', message: 'The agent run failed' };
}
