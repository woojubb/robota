import { createHash, createHmac, randomBytes } from 'node:crypto';

import type { AccountStore } from './accounts/store.js';
import type { SecretStore } from './accounts/secret-store.js';
import { backendRefusal } from './accounts/validate.js';
import type { AuditLog, AuditResult } from './audit.js';
import type { IHostConfig } from './config.js';
import { errorMessage, HostError, scrub } from './errors.js';
import { RuntimePortError, type IRuntimePort, type IUnitStatus, type RuntimeBackend } from './runtime/port.js';
import { unitSpecOf } from './unit-spec.js';

export interface IBackoff {
  baseMs: number;
  maxMs: number;
}

export interface IReconcileReport {
  guard: 'verified' | 'unverified';
  /** Units started again because their account should be running. */
  started: string[];
  /** Units successfully stopped, including already-stopped units checked after guard failure. */
  stopped: string[];
  failed: Array<{ account: string; reason: string }>;
  /** Units of this install with no record. Reported, never deleted. */
  orphans: string[];
  /** Running units that report unhealthy. */
  unhealthy: string[];
  /** Accounts not retried yet because an earlier try failed. */
  backedOff: string[];
}

/** Outcome of a guard-only pass after provider recovery has failed. */
export interface IRecoveryGuardReport {
  guard: 'verified' | 'unverified';
  stopped: string[];
  failed: Array<{ account: string; reason: string }>;
}

export interface IReconcilerDeps {
  config: IHostConfig;
  store: AccountStore;
  secrets: SecretStore;
  runtime: IRuntimePort;
  audit: AuditLog;
  applyRoutes(): Promise<void>;
  /** Whether the last route apply succeeded; a pass that finds it did not applies them again. */
  routesCurrent(): boolean;
  now(): number;
  backoff: IBackoff;
}

const ACTOR = 'reconcile';
export const RECONCILE_AUDIT_WRITE_FAILURE = 'audit: write failed';
type GuardStop = { account: string; result: AuditResult; reason: string };
type GuardRoute = 'applied' | 'failed' | 'skipped';
type GuardAuditEvent = { signature: string; result: 'failed' | 'recovered'; reason: string };
type GuardAuditState = {
  command: string;
  account: string | null;
  observed: string;
  terminal: boolean;
  pending: GuardAuditEvent[];
  omitted: number;
};
const MAX_PENDING_GUARD_EVENTS = 8;
// Includes summary/list/route keys. One additional slot is reserved for overflow reporting.
const MAX_TRACKED_GUARD_KEYS = 256;
type GuardOverflow = { count: number; hash: ReturnType<typeof createHmac> };

/**
 * Brings units to what the records say. It fails closed: when the guard cannot be verified it
 * stops every unit instead of leaving any running unguarded.
 */
export class Reconciler {
  private readonly retry = new Map<string, { failures: number; nextAt: number }>();
  private readonly lastStart = new Map<string, number>();
  private readonly reportedOrphans = new Set<string>();
  private readonly guardFailureAudit = new Map<string, GuardAuditState>();
  private readonly guardErrorKey = randomBytes(32);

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

  private async record(
    report: Pick<IReconcileReport, 'failed'>,
    command: string,
    account: string | null,
    result: AuditResult,
    reason: string | null,
  ): Promise<boolean> {
    try {
      await this.deps.audit.append({ actor: ACTOR, command, account, result, reason });
      return true;
    } catch {
      // Auditing follows the action; failure to record it must not alter its result or stop the pass.
      report.failed.push({ account: account ?? '*', reason: RECONCILE_AUDIT_WRITE_FAILURE });
      return false;
    }
  }

  /** Keep diagnostic identity without exposing untrusted exception text or reading credentials. */
  describeGuardError(error: unknown): string {
    const code = error instanceof RuntimePortError || error instanceof HostError ? error.code : 'unknown';
    const ref = createHmac('sha256', this.guardErrorKey).update(errorMessage(error)).digest('hex').slice(0, 16);
    return `${code} (ref ${ref})`;
  }

  private async flushGuardEvents(report: Pick<IReconcileReport, 'failed'>, key: string): Promise<void> {
    const state = this.guardFailureAudit.get(key);
    if (!state) return;
    while (state.pending.length > 0) {
      const event = state.pending[0];
      if (event === undefined || !(await this.record(report, state.command, state.account, event.result, event.reason))) return;
      state.pending.shift();
    }
    if (state.omitted > 0) {
      const reason = `${state.omitted} additional state changes could not be retained while audit was unavailable`;
      if (!(await this.record(report, state.command, state.account, 'failed', reason))) return;
      state.omitted = 0;
    }
    if (state.terminal) this.guardFailureAudit.delete(key);
  }

  private async transitionGuardFailure(
    report: Pick<IReconcileReport, 'failed'>,
    key: string,
    command: string,
    account: string | null,
    result: 'failed' | 'recovered',
    reason: string,
    terminal: boolean,
    overflow?: GuardOverflow,
  ): Promise<void> {
    let state = this.guardFailureAudit.get(key);
    if (state === undefined) {
      if (terminal) return;
      if (key !== 'overflow' && this.guardFailureAudit.size >= MAX_TRACKED_GUARD_KEYS) {
        if (overflow === undefined) throw new Error('Guard audit overflow context is missing');
        overflow.count += 1;
        overflow.hash.update(JSON.stringify({ key, result, reason }));
        return;
      }
      state = { command, account, observed: '', terminal: false, pending: [], omitted: 0 };
      this.guardFailureAudit.set(key, state);
    }
    const signature = createHash('sha256').update(JSON.stringify({ result, reason })).digest('hex');
    if (state.observed !== signature) {
      // Once a gap exists, keep omitting newer changes until its marker is persisted. Otherwise a
      // partial flush could write a newer event before reporting an earlier omitted one.
      if (state.omitted === 0 && state.pending.length < MAX_PENDING_GUARD_EVENTS) {
        state.pending.push({ signature, result, reason });
      } else {
        state.omitted += 1;
      }
      state.observed = signature;
    }
    state.terminal = terminal;
    await this.flushGuardEvents(report, key);
  }

  private async resolveGuardFailure(
    report: Pick<IReconcileReport, 'failed'>,
    key: string,
    result: 'recovered' | 'failed',
    reason: string,
  ): Promise<void> {
    const previous = this.guardFailureAudit.get(key);
    if (!previous) return;
    await this.transitionGuardFailure(report, key, previous.command, previous.account, result, reason, true);
  }

  /** Summarize an unchanged outage once and audit each changed failure without truncation. */
  private async recordGuard(
    report: Pick<IReconcileReport, 'failed'>,
    entries: GuardStop[],
    listFailed: boolean,
    route: GuardRoute,
    recoveryFailed: boolean,
  ): Promise<void> {
    const outcomes = [...entries].sort((left, right) => left.account.localeCompare(right.account));
    const overflow: GuardOverflow = { count: 0, hash: createHmac('sha256', this.guardErrorKey) };
    const failed = outcomes.filter((entry) => entry.result === 'failed');
    const summary = `network guard not verified; provider recovery failed: ${recoveryFailed}; ` +
      `stops succeeded: ${outcomes.length - failed.length}; stops failed: ${failed.length}; ` +
      `unit list failed: ${listFailed}; routes: ${route}`;
    await this.transitionGuardFailure(report, 'summary', 'reconcile', null, 'failed', summary, false, overflow);
    if (listFailed) {
      const reason = report.failed.find((entry) => entry.account === '*' && entry.reason.startsWith('list: '))?.reason;
      if (reason) await this.transitionGuardFailure(report, 'list', 'reconcile-list', null, 'failed', reason, false, overflow);
    } else {
      await this.resolveGuardFailure(report, 'list', 'recovered', 'unit listing succeeded');
      const present = new Set(outcomes.map((entry) => entry.account));
      for (const [key, previous] of this.guardFailureAudit) {
        if (key.startsWith('stop:') && previous.account !== null && !present.has(previous.account)) {
          await this.resolveGuardFailure(report, key, 'failed', 'unit no longer listed; stop outcome unknown');
        }
      }
    }
    for (const entry of outcomes) {
      const key = `stop:${entry.account}`;
      if (entry.result === 'failed') {
        await this.transitionGuardFailure(report, key, 'reconcile-stop', entry.account, 'failed', entry.reason, false, overflow);
      } else {
        await this.resolveGuardFailure(report, key, 'recovered', 'stop succeeded');
      }
    }
    if (route === 'failed') {
      const reason = report.failed.find((entry) => entry.account === '*' && entry.reason.startsWith('routes: '))?.reason;
      if (reason) await this.transitionGuardFailure(report, 'routes', 'reconcile-routes', null, 'failed', reason, false, overflow);
    } else if (route === 'applied') {
      await this.resolveGuardFailure(report, 'routes', 'recovered', 'route update succeeded');
    }
    if (overflow.count > 0) {
      report.failed.push({
        account: '*', reason: `guard audit capacity exceeded; ${overflow.count} observations not retained`,
      });
      const ref = overflow.hash.digest('hex').slice(0, 16);
      const reason = `${overflow.count} guard audit observations not retained due to capacity (ref ${ref})`;
      await this.transitionGuardFailure(report, 'overflow', 'reconcile-overflow', null, 'failed', reason, false);
    } else {
      await this.resolveGuardFailure(report, 'overflow', 'recovered', 'guard audit capacity no longer exceeded');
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

  /**
   * Recovery cannot safely continue into a normal pass. Check the guard without relying on the
   * account store, and attempt all emergency stops before waiting for routes or audit writes.
   */
  async guardAfterRecoveryFailure(): Promise<IRecoveryGuardReport> {
    const report: IRecoveryGuardReport = { guard: 'verified', stopped: [], failed: [] };
    if ((await this.verifiedBackend()) !== undefined) {
      // Retry pending audit records without running a normal pass or starting/stopping units.
      for (const key of this.guardFailureAudit.keys()) await this.flushGuardEvents(report, key);
      return report;
    }
    report.guard = 'unverified';
    const entries: GuardStop[] = [];
    let listFailed = false;
    let units: IUnitStatus[] = [];
    try {
      units = await this.deps.runtime.list();
    } catch (error) {
      listFailed = true;
      report.failed.push({ account: '*', reason: `list: ${this.describeGuardError(error)}` });
    }
    for (const unit of units) {
      try {
        await this.deps.runtime.stop(unit.account);
        report.stopped.push(unit.account);
        entries.push({ account: unit.account, result: 'ok', reason: 'network guard not verified' });
      } catch (error) {
        const reason = this.describeGuardError(error);
        report.failed.push({ account: unit.account, reason: `stop: ${reason}` });
        entries.push({ account: unit.account, result: 'failed', reason: `stop: ${reason}` });
      }
    }
    let route: GuardRoute = 'skipped';
    if (report.failed.length === 0) {
      try {
        await this.deps.applyRoutes();
        route = 'applied';
      } catch (error) {
        route = 'failed';
        report.failed.push({ account: '*', reason: `routes: ${this.describeGuardError(error)}` });
      }
    } else {
      // Rebuilding routes from still-running units can expose them while the guard is unverified.
      report.failed.push({
        account: '*',
        reason: 'routes: not updated because stopping units was incomplete',
      });
    }
    await this.recordGuard(report, entries, listFailed, route, true);
    return report;
  }

  /** Best effort, as in the control plane: an image that cannot be released only costs disk. */
  private async releaseIfUnused(imageId: string): Promise<void> {
    if (this.deps.store.list().some((r) => r.imageId === imageId)) return;
    await this.deps.runtime.releaseImage(imageId).catch(() => undefined);
  }

  private async stopEverything(
    report: IReconcileReport,
  ): Promise<{ entries: GuardStop[]; listFailed: boolean }> {
    const entries: GuardStop[] = [];
    let listFailed = false;
    let units: IUnitStatus[] = [];
    try {
      units = await this.deps.runtime.list();
    } catch (error) {
      listFailed = true;
      report.failed.push({ account: '*', reason: `list: ${this.describeGuardError(error)}` });
    }
    for (const unit of units) {
      try {
        await this.deps.runtime.stop(unit.account);
        report.stopped.push(unit.account);
        entries.push({ account: unit.account, result: 'ok', reason: 'network guard not verified' });
      } catch (error) {
        const reason = `stop: ${this.describeGuardError(error)}`;
        report.failed.push({ account: unit.account, reason });
        entries.push({ account: unit.account, result: 'failed', reason });
      }
    }
    return { entries, listFailed };
  }

  async pass(): Promise<IReconcileReport> {
    const { runtime, store, secrets, config } = this.deps;
    const report: IReconcileReport = {
      guard: 'verified',
      started: [],
      stopped: [],
      failed: [],
      orphans: [],
      unhealthy: [],
      backedOff: [],
    };

    const hostBackend = await this.verifiedBackend();
    if (hostBackend === undefined) {
      report.guard = 'unverified';
      const { entries, listFailed } = await this.stopEverything(report);
      let routeFailure: string | undefined;
      let route: GuardRoute = 'skipped';
      if (report.failed.length === 0) {
        try {
          await this.deps.applyRoutes();
          route = 'applied';
        } catch (error) {
          route = 'failed';
          routeFailure = this.describeGuardError(error);
        }
      } else {
        // Still-running units must not be reintroduced as active upstreams.
        routeFailure = 'not updated because stopping units was incomplete';
      }
      if (routeFailure !== undefined) {
        report.failed.push({ account: '*', reason: `routes: ${routeFailure}` });
      }
      await this.recordGuard(report, entries, listFailed, route, false);
      return report;
    }

    if (this.guardFailureAudit.size > 0) {
      for (const key of this.guardFailureAudit.keys()) await this.flushGuardEvents(report, key);
      const pending = [...this.guardFailureAudit.values()].some((state) => state.pending.length > 0 || state.omitted > 0);
      if (!pending) {
        await this.resolveGuardFailure(
          report, 'summary',
          'recovered',
          'network guard verified; earlier stop failures were not rechecked',
        );
        if (!this.guardFailureAudit.has('summary')) {
          this.guardFailureAudit.clear();
        }
      }
    }

    const units = new Map((await runtime.list()).map((u) => [u.account, u]));
    let changed = false;
    const records = store.list();
    for (const account of records) {
      const unit = units.get(account.id);
      if (account.state === 'suspended') {
        if (unit?.state === 'running') {
          try {
            await runtime.stop(account.id);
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
      if (account.state !== 'active') continue;
      let current = unit;
      const otherImage = unit?.imageId !== undefined && unit.imageId !== account.imageId;
      if (
        unit?.state === 'running' &&
        (otherImage || unit.providerRevision !== account.providerRevision)
      ) {
        try {
          await runtime.stop(account.id);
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
        await this.deps.applyRoutes();
      } catch (error) {
        const reason = errorMessage(error);
        report.failed.push({ account: '*', reason: `routes: ${reason}` });
        await this.record(report, 'reconcile-routes', null, 'failed', reason);
      }
    }
    return report;
  }
}
