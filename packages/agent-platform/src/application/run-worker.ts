import type { IRunError, IUsage } from '../contracts/index.js';
import type { IRun, IRunRef } from '../domain/records.js';
import { UNKNOWN_USAGE, isValidSettlement, type ISettlement } from '../domain/run.js';
import { DomainError } from '../kernel/errors.js';
import { ExecutionError, type ICapabilityExecutor, type TReportError } from './ports.js';
import type { IRunExecution } from './services.js';

export interface IRunWorkerConfig {
  /** The executor's name, under which each segment it works on holds its own lease. */
  owner: string;
  /** How long a claim lasts without a heartbeat; an executor that stops beating loses its run. */
  leaseMs: number;
  heartbeatMs: number;
  /** Waits between attempts to record an outcome when the data host does not answer. */
  settleRetryDelaysMs?: readonly number[];
  /**
   * The longest one segment may run. Past it the segment is aborted and the run fails saying so, even if
   * the capability ignores the abort, so nothing holds an executor or a lease forever. It must end well
   * inside the time a host gives a stopping executor. Ten minutes by default.
   */
  segmentTimeoutMs?: number;
  report?: TReportError;
}

/**
 * Executes the runs it is handed, one segment per dispatch: claim, execute while keeping the lease,
 * settle. The heartbeat also carries cancellation, because a cancel request is only visible on the run
 * record. A segment starts from the run's saved state and its caller's answer, when there are any.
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
    const { leaseMs, heartbeatMs } = this.config;
    // Named for this segment alone: the id of a run deleted meanwhile may start another run here, and
    // nothing this segment still says may reach that one.
    const owner = `${this.config.owner}/${crypto.randomUUID()}`;
    const run = await this.execution.claim(ref, owner, leaseMs);
    if (!run) return;
    // A queued reservation can be revoked or run out of units before the executor claims it.
    // Check here even for capabilities that have no model and never inspect an allowance.
    if (run.reserved && !(run.allowance && run.allowance > 0)) {
      await this.execution.settle(ref, owner, {
        status: 'failed',
        error: {
          code: 'unavailable',
          reason: 'reservation-unavailable',
          message: 'No reserved capacity is available for this segment',
        },
        usage: { status: 'reported', units: 0, detail: {} },
      });
      return;
    }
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
    let stepsRefused = false;
    /** What the capability noted last, for when it ends without saying what it used. */
    let noted: IUsage | undefined;
    const heed = (current: IRun | undefined): void => {
      if (!current) lost = true;
      else if (current.cancelRequested) cancelled = true;
      if (lost || cancelled) controller.abort();
    };
    const beat = setInterval(() => {
      void this.execution
        .heartbeat(ref, owner, leaseMs)
        .then(heed)
        .catch((error: unknown) => this.config.report?.(error, 'heartbeat'));
    }, heartbeatMs);
    const spending = async (usage: IUsage): Promise<void> => {
      noted = usage;
      try {
        heed(await this.execution.spending(ref, owner, usage));
      } catch (error) {
        if (run.reserved) {
          controller.abort();
          throw new ExecutionError('failed', 'Unable to authorize the next step', {
            reason:
              error instanceof DomainError
                ? (error.detail.reason ?? error.code)
                : 'authorization_unavailable',
          });
        }
        // The note is for a worker that vanishes; this one still settles what it used.
        this.config.report?.(error, 'spending');
      }
      if (run.reserved && controller.signal.aborted)
        throw new ExecutionError('cancelled', 'The run stopped before authorization');
    };
    const report = async (steps: unknown[]): Promise<boolean> => {
      try {
        const current = await this.execution.progress(ref, owner, steps);
        if (current) return true;
        lost = true;
        controller.abort();
        return false;
      } catch (error) {
        if (isOversized(error)) {
          // The ledger refuses these steps (too many or too large): carrying on would lose them unseen,
          // so the segment stops and the run fails saying why.
          stepsRefused = true;
          controller.abort();
          return false;
        }
        // Progress is a view of the work, not the work: a failed delivery is reported and the run goes on.
        this.config.report?.(error, 'progress');
        return !controller.signal.aborted;
      }
    };
    let settlement: ISettlement;
    let timedOut = false;
    let giveUp: (() => void) | undefined;
    const segmentMs = this.config.segmentTimeoutMs ?? SEGMENT_TIMEOUT_MS;
    const deadline = setTimeout(() => {
      timedOut = true;
      controller.abort();
      // A capability that ignores the abort is not waited for beyond a short grace.
      setTimeout(() => giveUp?.(), ABORT_GRACE_MS);
    }, segmentMs);
    try {
      // The request was normalized by this run's own capability, so it is the type its executor takes.
      const working = executor.execute(run.request as never, controller.signal, {
        ...(run.state !== undefined ? { state: run.state } : {}),
        ...(run.answer !== undefined ? { answer: run.answer } : {}),
        ...(run.allowance !== undefined ? { allowance: run.allowance } : {}),
        run: ref,
        spending,
        report,
        connection: (name) => this.execution.connection(ref, owner, name),
        flagConnection: async (name, attention) => {
          await this.execution.flagConnection(ref, owner, name, attention);
        },
        claimConnectionRenewal: (name, ms) =>
          this.execution.claimConnectionRenewal(ref, owner, name, ms),
        saveConnectionSecrets: (name, secrets, since) =>
          this.execution.saveConnectionSecrets(ref, owner, name, secrets, since),
      });
      // Once given up on, its late failure must not surface as an unhandled rejection.
      working.catch(() => undefined);
      const outcome = await Promise.race([
        working,
        new Promise<never>((_resolve, reject) => {
          giveUp = () => reject(new ExecutionError('failed', SEGMENT_TIMEOUT_MESSAGE));
        }),
      ]);
      settlement =
        'action' in outcome
          ? {
              status: 'requires_action',
              action: outcome.action,
              state: outcome.state,
              usage: outcome.usage,
            }
          : { status: 'succeeded', ...outcome };
    } catch (error) {
      const stopped = cancelled || (error instanceof ExecutionError && error.code === 'cancelled');
      settlement = {
        status: stopped ? 'cancelled' : 'failed',
        ...(stopped ? {} : { error: describe(error) }),
        // What the executor reports as already spent stays metered, or else what it noted before its
        // last step; a failure with neither is unknown.
        usage: (error instanceof ExecutionError && error.usage) || noted || UNKNOWN_USAGE,
      };
    } finally {
      clearTimeout(deadline);
      clearInterval(beat);
    }
    if (timedOut && !cancelled) {
      settlement = {
        status: 'failed',
        error: { code: 'failed', message: SEGMENT_TIMEOUT_MESSAGE },
        usage: settlement.usage ?? UNKNOWN_USAGE,
      };
    }
    if (stepsRefused) {
      settlement = {
        status: 'failed',
        error: { code: 'failed', message: STEPS_REFUSED_MESSAGE },
        usage: settlement.usage ?? UNKNOWN_USAGE,
      };
    }
    if (!lost) await this.settle(ref, owner, settlement);
  }

  /**
   * Record the outcome, retrying a failed delivery: settling is idempotent (a finished run refuses a
   * second settlement), and giving up would let the lease expire and turn a success into an interruption.
   */
  private async settle(ref: IRunRef, owner: string, settlement: ISettlement): Promise<void> {
    const delays = this.config.settleRetryDelaysMs ?? [250, 1_000, 4_000];
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.execution.settle(ref, owner, settlement);
        return;
      } catch (error) {
        const refused = error instanceof DomainError && error.code !== 'internal';
        if (isOversized(error) && !isFallback(settlement)) {
          // The ledger, or the link to it, refused what the executor reported (an outcome too large to
          // carry or store, or usage it cannot record); retrying cannot help, so record the run as failed
          // instead of losing it to an interruption, keeping the reported usage when that is recordable.
          this.config.report?.(error, 'settle');
          return this.settle(ref, owner, {
            status: 'failed',
            error: {
              code: 'failed',
              message: FALLBACK_MESSAGE,
            },
            usage: isValidSettlement({ status: 'failed', usage: settlement.usage })
              ? (settlement.usage ?? UNKNOWN_USAGE)
              : UNKNOWN_USAGE,
          });
        }
        if (refused) throw error;
        const delay = delays[attempt];
        if (delay === undefined) throw error;
        this.config.report?.(error, 'settle');
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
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

const FALLBACK_MESSAGE = 'The run reported an outcome that could not be recorded';
/** The default longest segment, and how long an aborted one may take to stop and report its usage. */
const SEGMENT_TIMEOUT_MS = 10 * 60_000;
const ABORT_GRACE_MS = 5_000;
const SEGMENT_TIMEOUT_MESSAGE = 'The run took longer than one segment may run, and was stopped';
const STEPS_REFUSED_MESSAGE = 'The run reported more steps, or larger ones, than a run may record';

/** A refusal of what was reported, as opposed to a failure of getting it there. */
function isOversized(error: unknown): boolean {
  return (
    error instanceof DomainError &&
    (error.code === 'invalid_request' || error.code === 'payload_too_large')
  );
}

/** The failure this worker records in place of a refused outcome; refusing it too would loop. */
function isFallback(settlement: ISettlement): boolean {
  return settlement.status === 'failed' && settlement.error?.message === FALLBACK_MESSAGE;
}
