import type { AccountStore } from './accounts/store.js';
import type { SecretStore } from './accounts/secret-store.js';
import { backendRefusal } from './accounts/validate.js';
import type { AuditLog, AuditResult } from './audit.js';
import type { IHostConfig } from './config.js';
import { errorMessage, scrub } from './errors.js';
import type { IRuntimePort, IUnitStatus, RuntimeBackend } from './runtime/port.js';
import { runtimeReleaseRevision, unitSpecOf } from './unit-spec.js';

export interface IBackoff {
  baseMs: number;
  maxMs: number;
}

export interface IReconcileReport {
  guard: 'verified' | 'unverified';
  /** Units started again because their account should be running. */
  started: string[];
  /** Units stopped: running while suspended, or every unit when the guard failed. */
  stopped: string[];
  failed: Array<{ account: string; reason: string }>;
  /** Units of this install with no record. Reported, never deleted. */
  orphans: string[];
  /** Running units that report unhealthy. */
  unhealthy: string[];
  /** Accounts not retried yet because an earlier try failed. */
  backedOff: string[];
}

/** Runs `fire` after `ms` and returns the call that cancels it; tests replace it so none waits. */
export type Schedule = (fire: () => void, ms: number) => () => void;

export interface IReconcilerDeps {
  config: IHostConfig;
  store: AccountStore;
  secrets: SecretStore;
  runtime: IRuntimePort;
  audit: AuditLog;
  /** With `withhold`, every account is served as unavailable whatever the runtime reports. */
  applyRoutes(withhold: boolean): Promise<void>;
  /** Whether the routes are what a verified pass would build; a pass that finds they are not applies them again. */
  routesCurrent(): boolean;
  now(): number;
  backoff: IBackoff;
  schedule?: Schedule;
}

const ACTOR = 'reconcile';

/** How long a step that must not stall the pass may take before it counts as failed. */
export const STEP_TIMEOUT_MS = {
  list: 30_000,
  stop: 60_000,
  audit: 10_000,
  routes: 30_000,
} as const;

export const realSchedule: Schedule = (fire, ms) => {
  const timer = setTimeout(fire, ms);
  return () => clearTimeout(timer);
};

export const RECONCILE_AUDIT_WRITE_FAILURE = 'audit: write failed';

function emptyReport(): IReconcileReport {
  return {
    guard: 'verified',
    started: [],
    stopped: [],
    failed: [],
    orphans: [],
    unhealthy: [],
    backedOff: [],
  };
}

/**
 * Brings units to what the records say. It fails closed: when the guard cannot be verified it
 * stops every unit instead of leaving any running unguarded.
 */
export class Reconciler {
  private readonly retry = new Map<string, { failures: number; nextAt: number }>();
  private readonly lastStart = new Map<string, number>();
  private readonly reportedOrphans = new Set<string>();

  constructor(private readonly deps: IReconcilerDeps) {}

  /** Drops what the loop remembers of an account that was destroyed, so a later one of the same id starts clean. */
  forget(id: string): void {
    this.lastStart.delete(id);
    this.retry.delete(id);
  }

  /** What the loop has done about one account: its last restart and any backoff it is in. */
  accountStatus(id: string): {
    lastRestartAt: number | null;
    backoff: { failures: number; retryAt: number } | null;
  } {
    const wait = this.retry.get(id);
    return {
      lastRestartAt: this.lastStart.get(id) ?? null,
      backoff: wait ? { failures: wait.failures, retryAt: wait.nextAt } : null,
    };
  }

  /** The task's result, or a failure once it has run for `ms`; a task that never ends is left behind. */
  private bounded<T>(step: string, ms: number, task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const cancel = (this.deps.schedule ?? realSchedule)(
        () => reject(new Error(`${step} timed out after ${ms} ms`)),
        ms,
      );
      Promise.resolve().then(task).then(resolve, reject).finally(cancel);
    });
  }

  private async record(
    report: IReconcileReport,
    command: string,
    account: string | null,
    result: AuditResult,
    reason: string | null,
  ): Promise<boolean> {
    try {
      await this.bounded('audit write', STEP_TIMEOUT_MS.audit, () =>
        this.deps.audit.append({ actor: ACTOR, command, account, result, reason }),
      );
      return true;
    } catch {
      // Auditing follows the action; failure to record it must not alter its result or stop the pass.
      report.failed.push({ account: account ?? '*', reason: RECONCILE_AUDIT_WRITE_FAILURE });
      return false;
    }
  }

  /** The host's backend while the guard is verified, otherwise nothing. */
  private async verifiedBackend(): Promise<RuntimeBackend | undefined> {
    try {
      const description = await this.deps.runtime.describe();
      return description.guard.state === 'verified' ? description.backend : undefined;
    } catch {
      return undefined;
    }
  }

  /** Best effort, as in the control plane: an image that cannot be released only costs disk. */
  private async releaseIfUnused(imageId: string): Promise<void> {
    if (
      this.deps.store
        .list()
        .some((r) => r.imageId === imageId || r.release?.previous?.imageId === imageId)
    )
      return;
    await this.deps.runtime.releaseImage(imageId).catch(() => undefined);
  }

  /** Stops every running unit; false when the units could not be listed or one would not stop. */
  private async stopEverything(report: IReconcileReport): Promise<boolean> {
    let stoppedAll = true;
    let units: IUnitStatus[] = [];
    try {
      units = await this.bounded('list', STEP_TIMEOUT_MS.list, () => this.deps.runtime.list());
    } catch (error) {
      stoppedAll = false;
      report.failed.push({ account: '*', reason: errorMessage(error) });
    }
    for (const unit of units) {
      if (unit.state !== 'running') continue;
      try {
        await this.bounded('stop', STEP_TIMEOUT_MS.stop, () =>
          this.deps.runtime.stop(unit.account),
        );
        report.stopped.push(unit.account);
        await this.record(
          report,
          'reconcile-stop',
          unit.account,
          'ok',
          'network guard not verified',
        );
      } catch (error) {
        stoppedAll = false;
        const reason = errorMessage(error);
        report.failed.push({ account: unit.account, reason });
        await this.record(report, 'reconcile-stop', unit.account, 'failed', reason);
      }
    }
    return stoppedAll;
  }

  /** Stops every unit when the guard cannot be verified; returns the verified backend otherwise. */
  private async failClosed(report: IReconcileReport): Promise<RuntimeBackend | undefined> {
    const hostBackend = await this.verifiedBackend();
    if (hostBackend !== undefined) return hostBackend;
    report.guard = 'unverified';
    const stoppedAll = await this.stopEverything(report);
    await this.record(
      report,
      'reconcile',
      null,
      'failed',
      'network guard not verified; attempted to stop units',
    );
    try {
      // A unit that may still run is no upstream: nothing is served from the runtime's word alone.
      await this.bounded('apply', STEP_TIMEOUT_MS.routes, () => this.deps.applyRoutes(!stoppedAll));
    } catch (error) {
      const reason = errorMessage(error);
      report.failed.push({ account: '*', reason: `routes: ${reason}` });
      await this.record(report, 'reconcile-routes', null, 'failed', reason);
    }
    return undefined;
  }

  /**
   * The guard half of a pass, for when the rest cannot run: units are stopped if the guard is
   * unverified, and nothing is started.
   */
  async enforceGuard(): Promise<IReconcileReport> {
    const report = emptyReport();
    await this.failClosed(report);
    return report;
  }

  async pass(): Promise<IReconcileReport> {
    const { runtime, store, secrets, config } = this.deps;
    const report = emptyReport();

    const hostBackend = await this.failClosed(report);
    if (hostBackend === undefined) return report;

    const listed = await this.bounded('list', STEP_TIMEOUT_MS.list, () => runtime.list());
    const units = new Map(listed.map((u) => [u.account, u]));
    let changed = false;
    const records = store.list();
    for (const account of records) {
      const unit = units.get(account.id);
      if (account.state === 'suspended') {
        if (unit?.state === 'running') {
          try {
            await this.bounded('stop', STEP_TIMEOUT_MS.stop, () => runtime.stop(account.id));
            report.stopped.push(account.id);
            changed = true;
            await this.record(report, 'reconcile-stop', account.id, 'ok', 'account is suspended');
          } catch (error) {
            const reason = errorMessage(error);
            report.failed.push({ account: account.id, reason });
            await this.record(report, 'reconcile-stop', account.id, 'failed', reason);
          }
        }
        continue;
      }
      if (account.state !== 'active' || account.releaseDrain) continue;
      let current = unit;
      const otherImage = unit?.imageId !== undefined && unit.imageId !== account.imageId;
      if (
        unit?.state === 'running' &&
        (otherImage ||
          unit.providerRevision !== account.providerRevision ||
          unit.releaseRevision !== runtimeReleaseRevision(account))
      ) {
        try {
          await this.bounded('stop', STEP_TIMEOUT_MS.stop, () => runtime.stop(account.id));
          report.stopped.push(account.id);
          changed = true;
          current = undefined;
          await this.record(
            report,
            'reconcile-stop',
            account.id,
            'ok',
            otherImage
              ? 'unit runs an unrecorded image'
              : 'unit runs an unrecorded provider revision',
          );
          if (otherImage && unit.imageId !== undefined) await this.releaseIfUnused(unit.imageId);
        } catch (error) {
          const reason = errorMessage(error);
          report.failed.push({ account: account.id, reason });
          await this.record(report, 'reconcile-stop', account.id, 'failed', reason);
          continue;
        }
      }
      if (current?.state === 'running') {
        this.retry.delete(account.id);
        if (!current.healthy) report.unhealthy.push(account.id);
        continue;
      }
      const wait = this.retry.get(account.id);
      if (wait && this.deps.now() < wait.nextAt) {
        report.backedOff.push(account.id);
        continue;
      }
      let known: string[] = [];
      try {
        // Refused like any failed start, so it is retried with backoff and not audited every pass.
        const refusal = backendRefusal(account, hostBackend);
        if (refusal !== undefined) throw new Error(refusal);
        const unitSecrets = await secrets.resolve(account);
        known = unitSecrets.modelApiKey ? [unitSecrets.modelApiKey] : [];
        const spec = unitSpecOf(account, config, store.installId);
        if (!unit) await runtime.provision(spec);
        await runtime.start(spec, unitSecrets);
        this.retry.delete(account.id);
        this.lastStart.set(account.id, this.deps.now());
        report.started.push(account.id);
        changed = true;
        await this.record(report, 'reconcile-start', account.id, 'ok', null);
      } catch (error) {
        const failures = (wait?.failures ?? 0) + 1;
        const delay = Math.min(
          this.deps.backoff.maxMs,
          this.deps.backoff.baseMs * 2 ** (failures - 1),
        );
        this.retry.set(account.id, { failures, nextAt: this.deps.now() + delay });
        const reason = scrub(errorMessage(error), known);
        report.failed.push({ account: account.id, reason });
        await this.record(report, 'reconcile-start', account.id, 'failed', reason);
      }
    }

    const recorded = new Set(records.map((r) => r.id));
    for (const unit of units.values()) {
      if (recorded.has(unit.account)) continue;
      report.orphans.push(unit.account);
      if (!this.reportedOrphans.has(unit.account)) {
        const audited = await this.record(
          report,
          'reconcile-orphan',
          unit.account,
          'ok',
          'unit has no record; left in place',
        );
        if (audited) this.reportedOrphans.add(unit.account);
      }
    }

    if (changed || !this.deps.routesCurrent()) {
      try {
        await this.deps.applyRoutes(false);
      } catch (error) {
        const reason = errorMessage(error);
        report.failed.push({ account: '*', reason: `routes: ${reason}` });
        await this.record(report, 'reconcile-routes', null, 'failed', reason);
      }
    }
    return report;
  }
}
