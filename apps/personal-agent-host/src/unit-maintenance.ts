import { HostError } from './errors.js';
import type { MaintenanceAction, MaintenanceKey } from './maintenance.js';
import {
  type IRuntimePort,
  type IUnitStatus,
  type MaintenanceOutcome,
  RuntimePortError,
} from './runtime/port.js';

/** Every drain call renews admission closed for this long; a host that goes away costs only this. */
export const LEASE_MS = 120_000;
/** How long a unit that was told to stop gets to exit; the engine's own stop grace period. */
const EXIT_WAIT_MS = 10_000;
const EXIT_POLL_MS = 250;

export const UNIT_BUSY_MESSAGE =
  'The unit still has admitted work to settle; retry once the work has finished';
const UNSUPPORTED =
  'The unit did not accept a live change. Its image may not support live model changes: upgrade ' +
  'the account to a current image first. If an earlier change was interrupted, retry in two minutes';
const NO_IDENTITY =
  'The unit was started before this host could drain it. Suspend and resume the account once, ' +
  'then retry';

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
    if (outcome === 'refused') throw new HostError('unit-unsupported', UNSUPPORTED);
    if (outcome === 'unknown') {
      throw new HostError('runtime-failed', 'The unit did not answer the drain request');
    }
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
   * running ones. The unit's answer is not trusted either way: a lost answer and a good one are
   * alike, and the container is what is looked at. Resolves when the container is no longer
   * running, or after the grace period; the caller then removes it, which stops it by the engine
   * if it still runs (safe: it was idle within the lease).
   */
  async stop(account: string, generation: string, operationId: string): Promise<void> {
    const outcome = await this.send(account, generation, 'stop', operationId);
    if (outcome === 'busy') throw new HostError('unit-busy', UNIT_BUSY_MESSAGE);
    if (outcome === 'refused') throw new HostError('unit-unsupported', UNSUPPORTED);
    for (let polls = 0; ; polls += 1) {
      const unit = await this.running(account);
      if (unit === undefined) return;
      // Another container is running: it was never proven idle, so it is not ours to stop.
      if (unit.generation !== generation) {
        throw new HostError('runtime-failed', 'The unit was replaced while it was stopping');
      }
      if (polls >= EXIT_WAIT_MS / EXIT_POLL_MS) return;
      await this.deps.sleep(EXIT_POLL_MS);
    }
  }
}
