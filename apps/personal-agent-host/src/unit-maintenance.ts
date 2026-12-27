import { HostError } from './errors.js';
import type { MaintenanceAction, MaintenanceKey } from './maintenance.js';
import {
  type IRuntimePort,
  type IUnitStatus,
  type MaintenanceOutcome,
  RuntimePortError,
  type StopStep,
} from './runtime/port.js';

/** Every drain call renews admission closed for this long; a host that goes away costs only this. */
export const LEASE_MS = 120_000;
/** How long a unit that was told to stop gets to exit; the engine's own stop grace period. */
const EXIT_WAIT_MS = 10_000;
const EXIT_POLL_MS = 250;

export const UNIT_BUSY_MESSAGE =
  'The unit still has admitted work to settle; retry once the work has finished';
const UNSUPPORTED =
  'The unit does not support live changes: its image, or the way it runs, does not allow them. ' +
  'Upgrade the account to a current image first; retrying will not help';
const CONFLICT_DRAIN =
  'Another change, or an earlier attempt that was interrupted, still holds the unit. Wait up to ' +
  'two minutes for it to end (or cancel that operation), then retry';
const CONFLICT_STOP =
  'The unit lost the change that was draining it (another change took it, or its two minutes ' +
  'ran out) before it was told to stop. Nothing was stopped: it is still running and open to ' +
  'work again. Retry';
export const STOP_FAILED_MESSAGE =
  'The unit could not finish stopping after it had closed its listeners (a process of the agent ' +
  'would not end, its state could not be saved, or work was still in flight), so it ended';
const DENIED =
  'The unit rejected the request as not genuine: it was started under another signing key or ' +
  'generation, or the clocks of the host and the unit disagree. Suspend and resume the account ' +
  'so it starts under the current key, check the host clock, then retry';
const NO_IDENTITY =
  'The unit was started before this host could drain it. Suspend and resume the account once, ' +
  'then retry';

/** The typed refusal for each way a unit turns a request down; `conflict` says what held it. */
function turnedDown(outcome: 'unsupported' | 'conflict' | 'denied', conflict: string): HostError {
  if (outcome === 'unsupported') return new HostError('unit-unsupported', UNSUPPORTED);
  if (outcome === 'conflict') return new HostError('unit-conflict', conflict);
  return new HostError('unit-denied', DENIED);
}

export interface IUnitMaintenanceDeps {
  runtime: IRuntimePort;
  key: MaintenanceKey;
  now(): number;
  /** Waits; tests replace it so nothing sleeps. */
  sleep(ms: number): Promise<void>;
}

/** A unit proven idle, or still busy. `generation` names the container the proof is about. */
export interface IDrained {
  state: 'idle' | 'busy';
  /** Absent when no unit was running, so there was nothing to prove. */
  generation?: string;
}

/**
 * What the control plane asks of a running personal unit before it stops it: to close admission and
 * prove it idle (`drain`), to reopen (`resume`), and to stop itself (`stop`). It signs every
 * request; the runtime only carries them.
 */
export class UnitMaintenance {
  constructor(private readonly deps: IUnitMaintenanceDeps) {}

  private async running(account: string): Promise<IUnitStatus | undefined> {
    try {
      const unit = await this.deps.runtime.inspect(account);
      return unit.state === 'running' ? unit : undefined;
    } catch (error) {
      if (error instanceof RuntimePortError && error.code === 'unknown-account') return undefined;
      throw error;
    }
  }

  private send(
    account: string,
    generation: string,
    action: MaintenanceAction,
    operationId: string,
  ): Promise<MaintenanceOutcome> {
    return this.deps.runtime.sendMaintenance(
      account,
      generation,
      this.deps.key.request({
        action,
        accountId: account,
        generation,
        operationId,
        ...(action === 'quiesce' && { leaseMs: LEASE_MS }),
        now: this.deps.now(),
      }),
    );
  }

  /**
   * Closes admission for another lease and says whether nothing is in flight. Calling it again
   * with the same operation renews the lease. A unit that is not running is idle by definition.
   */
  async drain(account: string, operationId: string): Promise<IDrained> {
    const unit = await this.running(account);
    if (unit === undefined) return { state: 'idle' };
    const { generation } = unit;
    if (generation === undefined) throw new HostError('unit-unsupported', NO_IDENTITY);
    const outcome = await this.send(account, generation, 'quiesce', operationId);
    if (outcome === 'busy') return { state: 'busy', generation };
    // Only a stop is answered `failed`; an answer that does not fit a drain is no answer.
    if (outcome === 'unknown' || outcome === 'failed' || typeof outcome === 'object') {
      throw new HostError('runtime-failed', 'The unit did not answer the drain request');
    }
    if (outcome !== 'ok') throw turnedDown(outcome, CONFLICT_DRAIN);
    return { state: 'idle', generation };
  }

  /** Reopens admission now instead of at the end of the lease. Never fails: the lease ends it anyway. */
  async resume(account: string, operationId: string, generation?: string): Promise<void> {
    try {
      const known = generation ?? (await this.running(account))?.generation;
      if (known !== undefined) await this.send(account, known, 'resume', operationId);
    } catch {
      // A unit that cannot be reached reopens by itself when the lease runs out.
    }
  }

  /**
   * Has the unit it proved idle stop itself, and waits for its container to be gone from the
   * running ones. A unit that ends says so, whether it stopped in order (`stopped`) or could not
   * finish after it had closed its listeners (`failed`); one that turns the request down was not
   * touched, and that is thrown. A lost answer and a good one are alike, and the container is what
   * is looked at. Resolves when the container is no longer running, or after the grace period; the
   * caller then removes it, which stops it by the engine if it still runs (safe: it was idle
   * within the lease, and one that failed no longer serves anyone).
   */
  async stop(
    account: string,
    generation: string,
    operationId: string,
    recordFailure: (failedAt?: StopStep) => Promise<void>,
  ): Promise<'stopped' | 'failed'> {
    const outcome = await this.send(account, generation, 'stop', operationId);
    if (outcome === 'busy') throw new HostError('unit-busy', UNIT_BUSY_MESSAGE);
    if (outcome === 'unsupported' || outcome === 'conflict' || outcome === 'denied') {
      throw turnedDown(outcome, CONFLICT_STOP);
    }
    const ended = outcome === 'failed' || typeof outcome === 'object' ? 'failed' : 'stopped';
    // Record the step before an inspection can fail or the container can be removed.
    if (ended === 'failed') await recordFailure(typeof outcome === 'object' ? outcome.failedAt : undefined);
    for (let polls = 0; ; polls += 1) {
      const unit = await this.running(account);
      if (unit === undefined) return ended;
      // Another container is running: it was never proven idle, so it is not ours to stop.
      if (unit.generation !== generation) {
        throw new HostError('runtime-failed', 'The unit was replaced while it was stopping');
      }
      if (polls >= EXIT_WAIT_MS / EXIT_POLL_MS) return ended;
      await this.deps.sleep(EXIT_POLL_MS);
    }
  }
}
