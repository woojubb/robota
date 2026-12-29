import { ANSWER_TIMEOUT_MS } from '../contracts/defaults.js';
import {
  TERMINAL_RUN_STATUSES,
  type IRunDeletionView,
  type IRunEvent,
  type IUsage,
  type IResourceEvent,
  type IResourceQuery,
  type ISupplyBudget,
} from '../contracts/index.js';
import {
  connectionBinding,
  reservationDayKey,
  nextConnectionUpdate,
  type IConnectionAttention,
  type IConnectionSecret,
  type IProject,
  type IRun,
  type IRunRef,
} from '../domain/records.js';
import {
  abandon,
  answer,
  claim,
  discard,
  expire,
  heartbeat,
  interrupt,
  measureProgress,
  isValidSettlement,
  isValidUsage,
  noteSpending,
  progress,
  requestCancel,
  settle,
  type ISettlement,
} from '../domain/run.js';
import { addMs, systemClock, utcDay, type TClock } from '../kernel/clock.js';
import { DomainError } from '../kernel/errors.js';
import { newActionId } from '../kernel/ids.js';
import type { ISecretBox } from '../kernel/secret-box.js';
import { accountDayKey } from './account-day.js';
import { type IResourcePolicy, resourceUsage, recordResource } from './resource-usage.js';
import {
  statement,
  projectQuote,
  setBudget,
  requireSupply,
  openClaim,
  authorizeStep,
  closeClaim,
} from './supply.js';
import { projectLimitsPolicy } from './admission.js';
import { checkConnectionRoom } from './connection-room.js';
import type { IAdmissionInput, IAdmissionPolicy, IRunRecords, ITransactional } from './ports.js';
import type {
  IAdmitInput,
  IClaimedRun,
  IDayUsage,
  IRunEvents,
  IRunExecution,
  IRunIntake,
  IRunRecovery,
} from './services.js';

const MAX_LEASE_MS = 3_600_000;
const MAX_PAGE = 100;
/** The most runs one transaction deletes, so it never holds the store long. */
const DELETE_BATCH = 200;
/** A project key cannot create an unbounded number of permanent absent-run fences. */
const DEFAULT_MAX_RETIRED_IDS_PER_PROJECT = 100_000;
const DEFAULT_MAX_RETIRED_IDS_TOTAL = 1_000_000;
/** How long after its day a member's count is kept, so a deleted account leaves it no longer either. */
const ACCOUNT_DAYS_KEPT = 2;
/** The longest a watch holds; below the request timeouts of the hosts that carry it. */
export const MAX_WATCH_MS = 25_000;

function guardLease(owner: string, leaseMs: number): void {
  if (typeof owner !== 'string' || owner.length === 0 || owner.length > 128) {
    throw new DomainError('invalid_request', 'Invalid lease owner');
  }
  if (!Number.isFinite(leaseMs) || leaseMs <= 0 || leaseMs > MAX_LEASE_MS) {
    throw new DomainError('invalid_request', 'Invalid lease duration');
  }
}

export interface ILedgerOptions {
  resources?: IResourcePolicy;
  clock?: TClock;
  /** A run queued longer than this was probably never dispatched and is dispatched again. */
  redispatchAfterMs?: number;
  /**
   * A run queued longer than this fails as `unavailable`, so a project's slot is not held forever when no
   * executor serves. It must outlast an executor's drain plus the redispatch delay.
   */
  queueTimeoutMs?: number;
  /** How long a run waits for its caller's answer before it fails as `expired`. */
  actionTimeoutMs?: number;
  admission?: IAdmissionPolicy;
  /**
   * Opens the connection secrets the directory sealed, for the executor holding a run, and marks the
   * mailbox a member's day is counted under.
   */
  secretBox?: ISecretBox;
  /** Finished runs older than this many days are deleted during recovery; absent keeps them. */
  runRetentionDays?: number;
  /** Hard cap on permanent retired IDs per project. Existing fences remain repeatable at the cap. */
  maxRetiredIdsPerProject?: number;
  /** Hard cap on permanent retired IDs across the store. */
  maxRetiredIdsTotal?: number;
  /** Called once a transaction that logged events for a project commits, such as to post them. */
  onEvents?: (projectId: string) => void;
}

/**
 * The one place that decides admission, claiming, settling and recovery, and that records each run's
 * events. Storage adapters only persist; every rule runs here, inside one transaction per operation.
 */
export class Ledger implements IRunIntake, IRunExecution, IRunRecovery, IRunEvents {
  private readonly clock: TClock;
  private readonly resources: IResourcePolicy;
  private readonly redispatchAfterMs: number;
  private readonly queueTimeoutMs: number;
  private readonly actionTimeoutMs: number;
  private readonly admission: IAdmissionPolicy;
  private readonly secretBox: ISecretBox | undefined;
  private readonly onEvents: ((projectId: string) => void) | undefined;
  private readonly retentionMs: number | undefined;
  private readonly maxRetiredIdsPerProject: number;
  private readonly maxRetiredIdsTotal: number;
  /** Watchers by run, woken when the run changes. Writes go through this ledger, so none is missed. */
  private readonly watchers = new Map<string, Set<() => void>>();

  constructor(
    private readonly storage: ITransactional<IRunRecords>,
    options: ILedgerOptions = {},
  ) {
    this.clock = options.clock ?? systemClock;
    this.resources = options.resources ?? {};
    this.redispatchAfterMs = options.redispatchAfterMs ?? 60_000;
    this.queueTimeoutMs = options.queueTimeoutMs ?? 30 * 60_000;
    if (this.queueTimeoutMs <= this.redispatchAfterMs)
      throw new Error('queueTimeoutMs must exceed redispatchAfterMs');
    this.actionTimeoutMs = options.actionTimeoutMs ?? ANSWER_TIMEOUT_MS;
    this.admission = options.admission ?? projectLimitsPolicy;
    this.secretBox = options.secretBox;
    this.onEvents = options.onEvents;
    this.maxRetiredIdsPerProject =
      options.maxRetiredIdsPerProject ?? DEFAULT_MAX_RETIRED_IDS_PER_PROJECT;
    if (!Number.isSafeInteger(this.maxRetiredIdsPerProject) || this.maxRetiredIdsPerProject < 1)
      throw new Error('maxRetiredIdsPerProject must be a positive integer');
    this.maxRetiredIdsTotal = options.maxRetiredIdsTotal ?? DEFAULT_MAX_RETIRED_IDS_TOTAL;
    if (!Number.isSafeInteger(this.maxRetiredIdsTotal) || this.maxRetiredIdsTotal < 1)
      throw new Error('maxRetiredIdsTotal must be a positive integer');
    if (
      options.runRetentionDays !== undefined &&
      (!Number.isSafeInteger(options.runRetentionDays) || options.runRetentionDays < 1)
    )
      throw new Error('runRetentionDays must be a positive integer');
    this.retentionMs =
      options.runRetentionDays === undefined ? undefined : options.runRetentionDays * 86_400_000;
  }

  /** A transaction that tells `onEvents` which projects it logged events for, once it commits. */
  private async transact<T>(fn: (tx: IRunRecords) => Promise<T>): Promise<T> {
    const onEvents = this.onEvents;
    if (!onEvents) return this.storage.transaction(fn);
    const logged = new Set<string>();
    const result = await this.storage.transaction((tx) =>
      fn(
        new Proxy(tx, {
          get(target, key) {
            if (key === 'appendEvent') {
              return (event: Parameters<IRunRecords['appendEvent']>[0]) => {
                logged.add(event.projectId);
                return target.appendEvent(event);
              };
            }
            const value: unknown = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
      ),
    );
    for (const projectId of logged) onEvents(projectId);
    return result;
  }

  async admit(input: IAdmitInput): Promise<{ run: IRun; created: boolean }> {
    const now = this.clock().toISOString();
    return this.transact(async (tx) => {
      const project = await tx.getProject(input.projectId);
      if (!project) throw new DomainError('not_found', 'Project not found');
      if (project.status !== 'active')
        throw new DomainError('project_suspended', 'This project is suspended');
      if (await tx.getRetiredRun(input.projectId, input.runId))
        throw new DomainError('run_conflict', 'This run id was retired');
      const existing = await tx.getRun(input.projectId, input.runId);
      if (existing) {
        if (existing.requestDigest !== input.requestDigest) {
          throw new DomainError('run_conflict', 'This run id was used with a different request');
        }
        return { run: existing, created: false };
      }
      const previous = input.previousRunId
        ? await tx.getRun(input.projectId, input.previousRunId)
        : undefined;
      if (input.previousRunId !== undefined) {
        // Another end user's run is answered as an unknown one, so nothing tells that it exists.
        if (
          !previous ||
          previous.capability !== input.capability ||
          previous.endUserId !== input.endUserId
        )
          throw new DomainError('invalid_request', 'previousRunId: no such run of this capability');
        if (previous.status !== 'succeeded' || previous.state === undefined)
          throw new DomainError(
            'invalid_request',
            'previousRunId: only a succeeded run that saved its state can be continued',
          );
      }
      const asked = await this.admissionInput(tx, project, input.capability, true, now);
      await this.checkLimits(asked);
      const run: IRun = {
        id: input.runId,
        ...(asked.reserved ? { reserved: asked.reserved } : {}),
        projectId: input.projectId,
        capability: input.capability,
        status: 'queued',
        request: input.request,
        requestDigest: input.requestDigest,
        ...(input.submissionIdentity ? { submissionIdentity: input.submissionIdentity } : {}),
        createdAt: now,
        queuedAt: now,
        // The continued run's state is copied, so this run does not depend on it staying around.
        ...(previous ? { previousRunId: previous.id, state: previous.state } : {}),
        ...(input.endUserId !== undefined ? { endUserId: input.endUserId } : {}),
      };
      if (run.reserved && project.ownerId && this.resources.supply)
        await openClaim(tx, this.resources.supply, now, run, project.ownerId);
      await tx.putRun(run);
      // Counted on the account when it is admitted, so a limit on runs holds whatever becomes of them.
      if (asked.accountKey !== undefined) await this.count(tx, asked.accountKey, run, now, 0, 1);
      if (run.reserved) await this.count(tx, reservationDayKey(run.projectId), run, now, 0, 1);
      await tx.appendEvent(event('run.admitted', run, now));
      return { run, created: true };
    });
  }

  /** The fence and ownership decision share the admission transaction. */
  retire(input: {
    projectId: string;
    runId: string;
    identity: string;
    requestDigest?: string;
    legacy?: { capability: string; endUserId: string };
  }): Promise<{ present: boolean }> {
    return this.transact(async (tx) => {
      const project = await tx.getProject(input.projectId);
      if (!project) throw new DomainError('not_found', 'Project not found');
      const retired = await tx.getRetiredRun(input.projectId, input.runId);
      if (retired && retired !== input.identity)
        throw new DomainError('run_conflict', 'This run id was retired by another request');
      const run = await tx.getRun(input.projectId, input.runId);
      if (!retired && run) {
        const same = input.legacy
          ? input.legacy.capability === run.capability && input.legacy.endUserId === run.endUserId
          : run.submissionIdentity !== undefined
            ? run.submissionIdentity === input.identity
            : input.requestDigest === run.requestDigest;
        if (!same) throw new DomainError('run_conflict', 'This run id holds another request');
      }
      if (!retired) {
        if ((await tx.countRetiredRuns(input.projectId)) >= this.maxRetiredIdsPerProject)
          throw new DomainError('quota_exceeded', 'This project has retired too many run ids', {
            reason: 'project-retired-ids',
          });
        if ((await tx.countRetiredRuns()) >= this.maxRetiredIdsTotal)
          throw new DomainError('quota_exceeded', 'This service has retired too many run ids', {
            reason: 'service-retired-ids',
          });
        await tx.putRetiredRun(input.projectId, input.runId, input.identity);
      }
      return { present: run !== undefined };
    });
  }

  get(projectId: string, runId: string): Promise<IRun | undefined> {
    return this.transact((tx) => tx.getRun(projectId, runId));
  }

  async watch(projectId: string, runId: string, waitMs: number): Promise<IRun | undefined> {
    const key = runKey(projectId, runId);
    let wake: () => void = () => undefined;
    const woken = new Promise<void>((resolve) => (wake = resolve));
    // Listen before reading, so a change between the read and the wait still wakes this watch.
    const listeners = this.watchers.get(key) ?? new Set();
    this.watchers.set(key, listeners.add(wake));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const run = await this.get(projectId, runId);
      const ms = Math.min(Math.max(0, Number.isFinite(waitMs) ? waitMs : 0), MAX_WATCH_MS);
      if (!run || callersTurn(run) || ms === 0) return run;
      await Promise.race([woken, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
      return await this.get(projectId, runId);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      listeners.delete(wake);
      if (listeners.size === 0) this.watchers.delete(key);
    }
  }

  async list(projectId: string, options: { limit: number; before?: string }) {
    const limit = Math.min(Math.max(1, Math.trunc(options.limit)), MAX_PAGE);
    const before = options.before ? decodeCursor(options.before) : undefined;
    const runs = await this.transact((tx) =>
      tx.listRuns(projectId, { limit: limit + 1, ...(before ? { before } : {}) }),
    );
    const page = runs.slice(0, limit);
    const last = page.at(-1);
    return runs.length > limit && last ? { runs: page, next: encodeCursor(last) } : { runs: page };
  }

  async cancel(projectId: string, runId: string): Promise<IRun | undefined> {
    const now = this.clock().toISOString();
    return this.changed(
      await this.transact(async (tx) => {
        const run = await tx.getRun(projectId, runId);
        if (!run) return undefined;
        const next = requestCancel(run, now);
        if (next === run) return run;
        if (next.status === 'cancelled') return this.finish(tx, next, now, 0);
        // A running run is only asked to stop: its executor, or recovery, finishes it.
        await tx.putRun(next);
        return next;
      }),
    );
  }

  discard(projectId: string, runId: string): Promise<IRunDeletionView> {
    return this.discardAll(async () => [{ projectId, runId }]);
  }

  discardOfEndUser(projectId: string, endUserId: string): Promise<IRunDeletionView> {
    return this.discardAll((tx) => tx.endUserRuns(projectId, endUserId, DELETE_BATCH + 1));
  }

  private async discardAll(
    find: (tx: IRunRecords) => Promise<IRunRef[]>,
  ): Promise<IRunDeletionView> {
    const now = this.clock().toISOString();
    const { refs, ...view } = await this.transact(async (tx) => {
      const found = await find(tx);
      const refs = found.slice(0, DELETE_BATCH);
      let deleted = 0;
      let stopping = 0;
      for (const ref of refs) {
        const run = await tx.getRun(ref.projectId, ref.runId);
        if (!run) continue;
        if (await this.discardOne(tx, run, now)) deleted += 1;
        else stopping += 1;
      }
      return { refs, deleted, stopping, more: found.length > refs.length };
    });
    for (const ref of refs) this.wake(ref.projectId, ref.runId);
    return view;
  }

  /** Whether the run is gone; one that works is deleted by whoever finishes it. */
  private async discardOne(tx: IRunRecords, run: IRun, now: string): Promise<boolean> {
    const next = discard(run, now);
    if (next.status === 'running') {
      await tx.putRun(next);
      return false;
    }
    if (TERMINAL_RUN_STATUSES.includes(run.status)) await tx.deleteRun(run.projectId, run.id);
    else await this.finish(tx, next, now, 0);
    return true;
  }

  async answer(
    projectId: string,
    runId: string,
    actionId: string,
    value: unknown,
  ): Promise<IRun | undefined> {
    const now = this.clock().toISOString();
    return this.changed(
      await this.transact(async (tx) => {
        const run = await tx.getRun(projectId, runId);
        if (!run) return undefined;
        const next = answer(run, actionId, value, now);
        if (!next) {
          throw new DomainError(
            'run_conflict',
            run.status === 'requires_action'
              ? 'This answer is for another action or came too late'
              : 'This run is not waiting for an answer',
          );
        }
        const project = await tx.getProject(projectId);
        if (!project || project.status !== 'active')
          throw new DomainError('project_suspended', 'This project is suspended');
        // The next segment spends like a new run, so the project's limits apply to it again.
        await this.checkLimits(
          await this.admissionInput(tx, project, run.capability, false, now, !!run.reserved),
        );
        await tx.putRun(next);
        await tx.appendEvent(event('run.answered', next, now));
        return next;
      }),
    );
  }

  async pricing() {
    return this.resources.supply?.catalog ?? null;
  }

  statement(accountId: string, month?: string) {
    return this.transact((tx) =>
      statement(
        tx,
        requireSupply(this.resources.supply),
        this.clock().toISOString(),
        accountId,
        month,
      ),
    );
  }

  setBudget(accountId: string, input: ISupplyBudget) {
    return this.transact((tx) =>
      setBudget(
        tx,
        requireSupply(this.resources.supply),
        this.clock().toISOString(),
        accountId,
        input,
      ),
    );
  }

  quote(projectId: string, month?: string) {
    return this.transact((tx) =>
      projectQuote(
        tx,
        requireSupply(this.resources.supply),
        this.clock().toISOString(),
        projectId,
        month,
      ),
    );
  }

  resourceUsage(projectId: string, query: IResourceQuery) {
    return this.transact((tx) => resourceUsage(tx, this.resources, projectId, query));
  }

  recordResource(projectId: string, event: IResourceEvent) {
    return this.transact((tx) =>
      recordResource(tx, this.resources, projectId, event, this.clock().toISOString()),
    );
  }

  usage(projectId: string): Promise<IDayUsage> {
    const day = utcDay(this.clock().toISOString());
    return this.transact(async (tx) => ({
      day,
      capabilities: await tx.listDay(projectId, day),
    }));
  }

  async claim(ref: IRunRef, owner: string, leaseMs: number): Promise<IClaimedRun | undefined> {
    guardLease(owner, leaseMs);
    const now = this.clock().toISOString();
    return this.transact(async (tx) => {
      const run = await tx.getRun(ref.projectId, ref.runId);
      const next = run && claim(run, owner, now, leaseMs);
      if (!next) return undefined;
      const project = await tx.getProject(next.projectId);
      const allowance =
        project &&
        (await this.admission.allowance(
          await this.admissionInput(tx, project, next.capability, false, now, !!next.reserved),
        ));
      if (next.reserved && allowance !== undefined) next.reservedAllowance = allowance;
      await tx.putRun(next);
      await tx.appendEvent(event('run.started', next, now));
      return { ...next, ...(allowance !== undefined ? { allowance } : {}) };
    });
  }

  async spending(ref: IRunRef, owner: string, usage: IUsage): Promise<IRun | undefined> {
    if (!isValidUsage(usage)) throw new DomainError('invalid_request', 'Invalid usage');
    return this.transact(async (tx) => {
      const run = await tx.getRun(ref.projectId, ref.runId);
      const next = run && noteSpending(run, owner, usage);
      if (next?.reserved && this.resources.supply && !next.cancelRequested)
        await authorizeStep(tx, this.resources.supply, this.clock().toISOString(), next, usage);
      if (next) await tx.putRun(next);
      return next;
    });
  }

  async progress(ref: IRunRef, owner: string, steps: unknown[]): Promise<IRun | undefined> {
    return this.changed(
      await this.transact(async (tx) => {
        const run = await tx.getRun(ref.projectId, ref.runId);
        if (!run) return undefined;
        const bytes = measureProgress(steps, run);
        if (bytes === undefined)
          throw new DomainError('invalid_request', 'The steps are malformed or pass a step bound');
        const next = progress(run, owner, steps as unknown[], bytes);
        if (next) await tx.putRun(next);
        return next;
      }),
    );
  }

  async connection(
    ref: IRunRef,
    owner: string,
    name: string,
  ): Promise<IConnectionSecret | undefined> {
    const found = await this.transact(async (tx) => {
      const run = await tx.getRun(ref.projectId, ref.runId);
      // Only the executor holding the run reads its project's secrets, and only while it holds it.
      if (run?.status !== 'running' || run.lease?.owner !== owner) return undefined;
      return tx.getConnection(run.projectId, name);
    });
    if (!found) return undefined;
    let secrets: Record<string, string> = {};
    if (found.sealedSecrets !== undefined) {
      if (!this.secretBox) {
        throw new DomainError(
          'internal',
          'This deployment has no keyring to open connection secrets',
        );
      }
      secrets = await this.secretBox.open(
        found.sealedSecrets,
        connectionBinding(found.projectId, found.name),
      );
    }
    return {
      name: found.name,
      kind: found.kind,
      config: found.config,
      secrets,
      updatedAt: found.updatedAt,
    };
  }

  /**
   * Leave, or clear with `undefined`, a public note on a connection for the people who manage it, such
   * as a service asking for more consent. It changes no secret and not the version a save names.
   */
  async flagConnection(
    ref: IRunRef,
    owner: string,
    name: string,
    attention: IConnectionAttention | undefined,
  ): Promise<boolean> {
    if (
      attention !== undefined &&
      (typeof attention.reason !== 'string' ||
        attention.reason.length === 0 ||
        attention.reason.length > 40 ||
        (attention.detail !== undefined &&
          (typeof attention.detail !== 'string' || attention.detail.length > 1_024)))
    ) {
      throw new DomainError('invalid_request', 'Invalid connection attention');
    }
    return this.transact(async (tx) => {
      const run = await tx.getRun(ref.projectId, ref.runId);
      if (run?.status !== 'running' || run.lease?.owner !== owner) return false;
      const current = await tx.getConnection(run.projectId, name);
      if (!current) return false;
      const { attention: _previous, ...rest } = current;
      await tx.putConnection({ ...rest, ...(attention ? { attention } : {}) });
      return true;
    });
  }

  /**
   * Claim the renewal of a connection's secrets for a run, so only one run at a time asks the service
   * for new ones (a renewal token is often good once). False while another run holds an unexpired
   * claim; saving the renewed secrets ends the claim.
   */
  async claimConnectionRenewal(
    ref: IRunRef,
    owner: string,
    name: string,
    ms: number,
  ): Promise<boolean> {
    guardLease(owner, ms);
    const now = this.clock().toISOString();
    const holder = `${owner}/${ref.runId}`;
    return this.transact(async (tx) => {
      const run = await tx.getRun(ref.projectId, ref.runId);
      if (run?.status !== 'running' || run.lease?.owner !== owner) return false;
      const current = await tx.getConnection(run.projectId, name);
      if (!current) return false;
      if (current.renewal && current.renewal.holder !== holder && current.renewal.until > now)
        return false;
      await tx.putConnection({ ...current, renewal: { holder, until: addMs(now, ms) } });
      return true;
    });
  }

  /**
   * Replace a connection's secrets for the executor holding a run, such as tokens it refreshed. Resolves
   * false when the connection changed since `since`, so the executor reads it again instead of
   * overwriting what another run or a person just stored.
   */
  async saveConnectionSecrets(
    ref: IRunRef,
    owner: string,
    name: string,
    secrets: Record<string, string>,
    since: string,
  ): Promise<boolean> {
    if (!this.secretBox) {
      throw new DomainError(
        'internal',
        'This deployment has no keyring to seal connection secrets',
      );
    }
    const sealed = await this.secretBox.seal(secrets, connectionBinding(ref.projectId, name));
    const now = this.clock().toISOString();
    return this.transact(async (tx) => {
      const run = await tx.getRun(ref.projectId, ref.runId);
      if (run?.status !== 'running' || run.lease?.owner !== owner) return false;
      const current = await tx.getConnection(run.projectId, name);
      if (!current || current.updatedAt !== since) return false;
      const { renewal: _done, ...rest } = current;
      const renewed = {
        ...rest,
        secretNames: Object.keys(secrets).sort(),
        sealedSecrets: sealed,
        updatedAt: nextConnectionUpdate(now, current.updatedAt),
      };
      const project = await tx.getProject(run.projectId);
      if (project) await checkConnectionRoom(tx, project, current, renewed);
      await tx.putConnection(renewed);
      return true;
    });
  }

  async heartbeat(ref: IRunRef, owner: string, leaseMs: number): Promise<IRun | undefined> {
    guardLease(owner, leaseMs);
    const now = this.clock().toISOString();
    return this.transact(async (tx) => {
      const run = await tx.getRun(ref.projectId, ref.runId);
      const next = run && heartbeat(run, owner, now, leaseMs);
      if (next) await tx.putRun(next);
      return next;
    });
  }

  async settle(ref: IRunRef, owner: string, settlement: ISettlement): Promise<IRun | undefined> {
    if (!isValidSettlement(settlement))
      throw new DomainError('invalid_request', 'Invalid settlement');
    const now = this.clock().toISOString();
    const action = { id: newActionId(), expiresAt: addMs(now, this.actionTimeoutMs) };
    return this.changed(
      await this.transact(async (tx) => {
        const run = await tx.getRun(ref.projectId, ref.runId);
        const next = run && settle(run, owner, settlement, now, action);
        if (!next) return undefined;
        const spent = settlement.usage?.units ?? 0;
        if (next.status !== 'requires_action') return this.finish(tx, next, now, spent);
        await tx.putRun(next);
        await this.meter(tx, next, now, spent, 0);
        await tx.appendEvent(event('run.waiting', next, now));
        return next;
      }),
    );
  }

  async recover(limit: number): Promise<{
    redispatch: IRunRef[];
    interrupted: number;
    expired: number;
    abandoned: number;
    dropped: number;
  }> {
    const now = this.clock().toISOString();
    const { redispatch, interrupted, expired, abandoned, dropped } = await this.transact(
      async (tx) => {
        const abandoned: IRun[] = [];
        // Abandoned first, so nothing about to fail is dispatched again in the same sweep.
        for (const ref of await tx.queuedBefore(addMs(now, -this.queueTimeoutMs), limit)) {
          const run = await tx.getRun(ref.projectId, ref.runId);
          const next = run && abandon(run, now);
          if (next) abandoned.push(await this.finish(tx, next, now, 0));
        }
        const redispatch = await tx.queuedBefore(addMs(now, -this.redispatchAfterMs), limit);
        const interrupted: IRun[] = [];
        for (const ref of await tx.leaseExpiredBefore(now, limit)) {
          const run = await tx.getRun(ref.projectId, ref.runId);
          const next = run && interrupt(run, now);
          if (next) interrupted.push(await this.finish(tx, next, now, run.spending?.units ?? 0));
        }
        const expired: IRun[] = [];
        for (const ref of await tx.actionExpiredBefore(now, limit)) {
          const run = await tx.getRun(ref.projectId, ref.runId);
          const next = run && expire(run, now);
          if (next) expired.push(await this.finish(tx, next, now, 0));
        }
        await tx.dropOwnedDaysBefore(utcDay(addMs(now, -ACCOUNT_DAYS_KEPT * 86_400_000)));
        // The retention takes only finished runs, never one queued, running or waiting.
        let dropped = 0;
        if (this.retentionMs !== undefined) {
          const stale = await tx.finishedBefore(addMs(now, -this.retentionMs), DELETE_BATCH);
          for (const ref of stale) await tx.deleteRun(ref.projectId, ref.runId);
          dropped = stale.length;
        }
        return { redispatch, interrupted, expired, abandoned, dropped };
      },
    );
    for (const run of [...abandoned, ...interrupted, ...expired]) this.changed(run);
    return {
      redispatch,
      interrupted: interrupted.length,
      expired: expired.length,
      abandoned: abandoned.length,
      dropped,
    };
  }

  /** Wake every watcher of a removed project's runs, so they answer not found instead of waiting out. */
  projectRemoved(projectId: string): void {
    for (const [key, listeners] of this.watchers)
      if (key.startsWith(`${projectId}/`)) for (const wake of listeners) wake();
  }

  async readEvents(after: number, limit: number) {
    const events = await this.transact((tx) =>
      tx.readEvents(
        Math.max(0, Math.trunc(after)),
        Math.min(Math.max(1, Math.trunc(limit)), MAX_PAGE),
      ),
    );
    return { events, next: events.at(-1)?.seq ?? after };
  }

  /** Wake the watchers of a run once a change to it is committed. */
  private changed(run: IRun | undefined): IRun | undefined {
    if (run) this.wake(run.projectId, run.id);
    return run;
  }

  private wake(projectId: string, runId: string): void {
    for (const wake of this.watchers.get(runKey(projectId, runId)) ?? []) wake();
  }

  /**
   * Persist a finished run, or delete it when its project asked for that, add its last segment's usage
   * to its capability's day counter and count the run, and log it: all at once. Earlier segments were
   * metered when they ended; a run that never started is not counted.
   */
  private async finish(tx: IRunRecords, run: IRun, now: string, spent: number): Promise<IRun> {
    if (run.reserved && this.resources.supply)
      await closeClaim(tx, this.resources.supply, now, run);
    if (run.discard) await tx.deleteRun(run.projectId, run.id);
    else await tx.putRun(run);
    if (run.startedAt !== undefined) await this.meter(tx, run, now, spent, 1);
    await tx.appendEvent(event('run.finished', run, now));
    return run;
  }

  private async meter(tx: IRunRecords, run: IRun, now: string, units: number, runs: number) {
    await this.count(tx, run.projectId, run, now, units, runs);
    // A member's usage is also kept on their mailbox, so it outlives the project and the account.
    if (run.reserved) await this.count(tx, reservationDayKey(run.projectId), run, now, units, 0);
    const key = await this.accountKey(tx, await tx.getProject(run.projectId), run.reserved);
    if (key !== undefined) await this.count(tx, key, run, now, units, 0);
  }

  /** What the owner's day is counted under; undefined for a project an operator made. */
  private async accountKey(tx: IRunRecords, project: IProject | undefined, reserved = false) {
    const ownerId = project?.ownerId;
    return ownerId === undefined ? undefined : accountDayKey(tx, ownerId, this.secretBox, reserved);
  }

  private async checkLimits(input: IAdmissionInput): Promise<void> {
    const refusal = await this.admission.check(input);
    if (!refusal) return;
    const { message, reason, resetsAt } = refusal;
    throw new DomainError('quota_exceeded', message, { reason, ...(resetsAt ? { resetsAt } : {}) });
  }

  private async admissionInput(
    tx: IRunRecords,
    project: IProject,
    capability: string,
    newRun: boolean,
    now: string,
    reserved = !!(project.ownerId && this.admission.reserved?.(project.ownerId, project.id)),
  ): Promise<IAdmissionInput> {
    const accountKey = await this.accountKey(tx, project, reserved);
    return {
      project,
      ...(reserved ? { reserved: true } : {}),
      capability,
      newRun,
      now,
      records: tx,
      ...(accountKey !== undefined ? { accountKey } : {}),
    };
  }

  /** Add to one day row of a run's capability: a project's, or its owner's. */
  private async count(
    tx: IRunRecords,
    key: string,
    run: IRun,
    now: string,
    units: number,
    runs: number,
  ) {
    const day = utcDay(now);
    const totals = await tx.getDay(key, day, run.capability);
    await tx.putDay(key, day, run.capability, {
      units: totals.units + units,
      runs: totals.runs + runs,
    });
  }
}

/** Finished, or waiting for its caller: either way nothing changes until someone else acts. */
function callersTurn(run: IRun): boolean {
  return TERMINAL_RUN_STATUSES.includes(run.status) || run.status === 'requires_action';
}

const runKey = (projectId: string, runId: string): string => `${projectId}/${runId}`;

// A run cursor is its position in the listing order; run ids cannot contain `~`.
function encodeCursor(run: IRun): string {
  return `${run.createdAt}~${run.id}`;
}
function decodeCursor(cursor: string): { createdAt: string; id: string } {
  const at = cursor.lastIndexOf('~');
  if (at <= 0) throw new DomainError('invalid_request', 'Invalid cursor');
  return { createdAt: cursor.slice(0, at), id: cursor.slice(at + 1) };
}

function event(type: IRunEvent['type'], run: IRun, at: string): Omit<IRunEvent, 'seq'> {
  return {
    at,
    type,
    projectId: run.projectId,
    runId: run.id,
    capability: run.capability,
    status: run.status,
    ...(type === 'run.finished' && run.usage ? { usage: run.usage } : {}),
  };
}
