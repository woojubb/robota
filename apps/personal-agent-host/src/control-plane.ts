import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

import {
  type IProviderOperation,
  isTerminalProviderOperationStatus,
  type TProviderOperationReason,
} from './accounts/provider-operation.js';
import {
  credentialsEqual,
  type IConfirmedCredential,
  type SecretStore,
} from './accounts/secret-store.js';
import type { AccountStore } from './accounts/store.js';
import {
  creationBinding,
  type ICreationIntent,
  type ICreationOperation,
} from './accounts/creation-operation.js';
import { ProjectCreations } from './project-creations.js';
import {
  pinDefinition,
  PROJECT_BINDING,
  PROJECT_ID,
  sameLineage,
  type IAgentRelease,
  type AgentContract,
} from './releases.js';
import {
  type IAccountRecord,
  type IAddAccountInput,
  type KeySource,
  PROVIDER_REVISION,
} from './accounts/types.js';
import {
  backendRefusal,
  hostnameFor,
  validateAccountId,
  validateApiKey,
  validateBackend,
  validateKeySource,
  validateLimits,
  validateProvider,
} from './accounts/validate.js';
import type { ISpoolFile, Spool } from './archive/spool.js';
import {
  ArchiveError,
  archiveSize,
  archiveStream,
  type IBackupManifest,
  stateEntries,
  storeState,
  verifyArchive,
} from './archive/state-archive.js';
import type { AuditLog } from './audit.js';
import { ALLOW_CONTAINER_SETTING, type IHostConfig, publicOrigin } from './config.js';
import { errorMessage, HostError, REFUSAL_CODES, scrub } from './errors.js';
import type { MaintenanceKey } from './maintenance.js';
import { loadPublishedRelease } from './project-api/recipes.js';
import type { IProxyPort, ProxySite } from './proxy/port.js';
import {
  type IBackoff,
  Reconciler,
  type IReconcileReport,
  realSchedule,
  type Schedule,
} from './reconcile.js';
import type {
  GuardState,
  IProviderInfo,
  IRuntimeDescription,
  IRuntimePort,
  IUnitLimits,
  IUnitSecrets,
  IUnitStatus,
  RuntimeBackend,
} from './runtime/port.js';
import { RuntimePortError } from './runtime/port.js';
import { STOP_FAILED_MESSAGE, UNIT_BUSY_MESSAGE, UnitMaintenance } from './unit-maintenance.js';
import { runtimeReleaseRevision, unitSpecOf } from './unit-spec.js';

export interface IControlPlaneDeps {
  config: IHostConfig;
  store: AccountStore;
  secrets: SecretStore;
  audit: AuditLog;
  runtime: IRuntimePort;
  proxy: IProxyPort;
  spool: Spool;
  /** Signs the maintenance requests a live change sends to a unit; the runtime never holds it. */
  maintenanceKey: MaintenanceKey;
  now?: () => number;
  backoff?: IBackoff;
  /** Replaces the timer that bounds the fail-closed steps and spaces the wait for an exit; for tests. */
  schedule?: Schedule;
}

export type { IAddAccountInput } from './accounts/types.js';

export interface IChangeProviderInput {
  provider: IProviderInfo;
  apiKey?: string;
  /** Used only for the disposable check, never for storage or the account's normal unit. */
  probeApiKey?: string;
  expectedRevision: string | null;
}

export interface IPrepareProviderOperationInput {
  model: string;
  expectedRevision: string | null;
  accountCreatedAt?: string;
}

export interface ICancelProviderOperationInput extends IPrepareProviderOperationInput {
  accountCreatedAt: string;
}

export interface IExecuteProviderOperationInput {
  probeApiKey?: string;
}

/** What a drain found: the unit has nothing in flight, or still has work to settle. */
export interface IProviderOperationDrain {
  state: 'idle' | 'busy';
}

export interface IProjectAttestation extends IConfirmedCredential {
  id: string;
  releaseId: string;
  providerType: string;
  modelId: string;
  projectId: string;
  projectBinding: string;
  imageId: string;
  runtimeGeneration: string;
  releaseRevision: string;
  providerRevision: string | null;
  createdAt: string;
  observedAt: string;
  state: 'ready';
  guard: 'verified';
}

export interface IAccountView {
  confirmedCredential?: IConfirmedCredential;
  id: string;
  projectBinding?: string;
  projectId?: string;
  release?: { id: string; revision: string; previous?: string; contract: AgentContract };
  hostname: string;
  url: string;
  backend: RuntimeBackend;
  state: IAccountRecord['state'];
  provider: IProviderInfo;
  providerRevision: string | null;
  keySource: KeySource;
  /** Whether a key is stored for this account; the key itself is never shown. */
  key: 'set' | 'unset';
  limits: IUnitLimits;
  imageId: string;
  createdAt: string;
  updatedAt: string;
  runtime: IUnitStatus | { state: 'unknown' };
}

export interface IUpgradeResult {
  /** The image id the configured unit image resolves to now. */
  target: string;
  moved: Array<{ id: string; from: string }>;
  /** Accounts already running the target image. */
  current: string[];
  /** Accounts not touched, with the reason (a suspended account cannot be proven healthy). */
  skipped: Array<{ id: string; reason: string }>;
}

/** A finished backup waiting to be read; the reader must call `release` when done with it. */
export interface IBackupHandle {
  manifest: IBackupManifest;
  /** The archive's byte length, known before it is streamed. */
  size: number;
  stream(): AsyncIterable<Buffer>;
  release(): Promise<void>;
}

export interface IRestoreResult {
  account: string;
  /** What the archive said about itself. */
  from: IBackupManifest;
  /** Whether the unit was running and has been started again. */
  restarted: boolean;
}

export type HealthProblemKind =
  'guard' | 'routes' | 'runtime' | 'unit-down' | 'unit-unhealthy' | 'unit-image' | 'unit-provider';

export interface IHealthProblem {
  kind: HealthProblemKind;
  /** The account the problem is about; null for a problem of the host. */
  account: string | null;
  message: string;
}

export interface IHealthReport {
  /** True only when `problems` is empty. */
  healthy: boolean;
  /** How many active accounts were checked. */
  checked: number;
  problems: IHealthProblem[];
}

export interface IStatusReport {
  runtime: Pick<IRuntimeDescription, 'backend' | 'isolation'> & { guard: GuardState };
  routesHash: string | null;
  baseDomain: string;
  /**
   * Accounts whose stored hostname lies under another domain than the configured one. Reported
   * only: the stored hostname stays authoritative and is never rewritten.
   */
  domainMismatches: Array<{ id: string; hostname: string }>;
  /** Audit writes that failed after their command had completed. */
  audit: { failures: number; last: string | null };
  accounts: Array<{
    id: string;
    desired: IAccountRecord['state'];
    actual: IUnitStatus['state'] | 'absent' | 'unknown';
    healthy: boolean;
    imageId: string;
    /** When the reconcile loop last started this account's unit again; null if it never has. */
    lastRestartAt: string | null;
    /** Set while the loop is waiting out failed restarts of this account's unit. */
    backoff: { failures: number; retryAt: string } | null;
  }>;
  /** Units of this install with no record. */
  orphans: string[];
}

const DEFAULT_ACTOR = 'operator';

function shortId(imageId: string): string {
  return imageId.replace(/^sha256:/u, '').slice(0, 12);
}

function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

/** A unit's status for an account view: the container's generation is the control plane's business. */
function shown(unit: IUnitStatus): IUnitStatus {
  const { generation: _generation, ...rest } = unit;
  return rest;
}

function names(ids: readonly string[]): string {
  return ids.length === 0 ? 'none' : ids.join(', ');
}
const DEFAULT_BACKOFF: IBackoff = { baseMs: 2_000, maxMs: 300_000 };

/**
 * The account lifecycle. One operation runs at a time, every command is audited, and a failure
 * leaves nothing half-made: a half-made account is removed, never kept.
 */
export class ControlPlane {
  private queue: Promise<unknown> = Promise.resolve();
  private known: string[] = [];
  private routesHash: string | null = null;
  private routesFailed = false;
  /** Set while a unit may still run after a failed stop: every account is then served as unavailable. */
  private routesWithheld = false;
  private auditFailures = 0;
  private lastAuditFailure: string | null = null;
  private readonly reconciler: Reconciler;
  private readonly creations: ProjectCreations;
  private readonly maintenance: UnitMaintenance;

  constructor(private readonly deps: IControlPlaneDeps) {
    this.maintenance = new UnitMaintenance({
      runtime: deps.runtime,
      key: deps.maintenanceKey,
      now: deps.now ?? Date.now,
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          (deps.schedule ?? realSchedule)(resolve, ms);
        }),
    });
    this.creations = new ProjectCreations({
      store: deps.store,
      runtime: deps.runtime,
      secrets: deps.secrets,
      timestamp: (minimum) => this.timestamp(minimum),
      catalogRelease: (id) => this.catalogRelease(id),
      create: (input, operation) => this.provisionUnlocked('add', input, operation),
    });
    this.reconciler = new Reconciler({
      config: deps.config,
      store: deps.store,
      secrets: deps.secrets,
      runtime: deps.runtime,
      audit: deps.audit,
      applyRoutes: (withhold) => {
        this.routesWithheld = withhold;
        return this.applyRoutes();
      },
      routesCurrent: () => this.routesHash !== null && !this.routesFailed && !this.routesWithheld,
      now: deps.now ?? Date.now,
      backoff: deps.backoff ?? DEFAULT_BACKOFF,
      ...(deps.schedule && { schedule: deps.schedule }),
    });
  }

  // ---- plumbing ----------------------------------------------------------------------------

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Drains the current queue after callers have stopped admitting work. */
  async waitForIdle(): Promise<void> {
    await this.queue;
  }

  private track(secret: string | undefined): void {
    if (secret) {
      this.known.push(secret);
      // Redact a whole credential before a shorter credential it may contain.
      this.known.sort((left, right) => right.length - left.length);
    }
  }

  /** The operation already happened, so an audit failure is surfaced in status, not as a failure. */
  private noteAuditFailure(error: unknown): void {
    this.auditFailures += 1;
    this.lastAuditFailure = scrub(errorMessage(error), this.known);
  }

  private toHostError(error: unknown): HostError {
    if (
      error instanceof HostError ||
      (error instanceof RuntimePortError && error.code === 'busy')
    ) {
      return new HostError(
        error instanceof HostError ? error.code : 'busy',
        scrub(error.message, this.known),
      );
    }
    return new HostError('runtime-failed', scrub(errorMessage(error), this.known));
  }

  private async command<T>(
    name: string,
    account: string | null,
    actor: string,
    task: () => Promise<T>,
    authenticate?: () => Promise<void>,
  ): Promise<T> {
    return this.exclusive(async () => {
      this.known = [];
      try {
        if (authenticate) await authenticate();
        const result = await task();
        await this.deps.audit
          .append({ actor, command: name, account, result: 'ok', reason: null })
          .catch((error: unknown) => this.noteAuditFailure(error));
        return result;
      } catch (error) {
        const failure = this.toHostError(error);
        await this.deps.audit
          .append({
            actor,
            command: name,
            account,
            result: REFUSAL_CODES.has(failure.code) ? 'refused' : 'failed',
            reason: failure.message,
          })
          .catch(() => undefined);
        throw failure;
      } finally {
        this.known = [];
      }
    });
  }

  private timestamp(minimum = Number.NEGATIVE_INFINITY): string {
    return isoOf(Math.max((this.deps.now ?? Date.now)(), minimum));
  }

  private accountCreationTime(id: string): string {
    let minimum = this.deps.store.minimumAccountCreationTime;
    for (const operation of this.deps.store.listProviderOperations()) {
      if (operation.accountId === id) {
        minimum = Math.max(minimum, Date.parse(operation.accountCreatedAt) + 1);
      }
    }
    return this.timestamp(minimum);
  }

  private require(id: string): IAccountRecord {
    const record = this.deps.store.get(validateAccountId(id));
    if (!record) throw new HostError('not-found', `No account named ${id}`);
    return record;
  }

  private requireNoProviderOperation(id: string): void {
    if (this.creations.pendingAccount(id))
      throw new HostError('busy', 'Project instance creation is in progress');
    if (this.deps.store.get(id)?.releaseDrain)
      throw new HostError('busy', 'Release recovery is in progress');
    const busy = this.deps.store
      .listProviderOperations()
      .some(
        (operation) =>
          operation.accountId === id && !isTerminalProviderOperationStatus(operation.status),
      );
    if (busy) throw new HostError('busy', `Account ${id} has a pending provider operation`);
  }

  private findProviderOperation(id: string, operationId: string): IProviderOperation | undefined {
    if (!PROVIDER_REVISION.test(operationId)) {
      throw new HostError('invalid-input', 'Invalid provider operation ID');
    }
    const operation = this.deps.store.getProviderOperation(validateAccountId(id), operationId);
    if (operation === undefined) return undefined;
    const account = this.deps.store.get(id);
    if (
      account === undefined
        ? !isTerminalProviderOperationStatus(operation.status)
        : account.createdAt !== operation.accountCreatedAt
    ) {
      throw new HostError('not-found', 'No provider operation with that ID');
    }
    return operation;
  }

  private requireProviderOperation(id: string, operationId: string): IProviderOperation {
    const operation = this.findProviderOperation(id, operationId);
    if (operation === undefined)
      throw new HostError('not-found', 'No provider operation with that ID');
    return operation;
  }

  private providerOperationAccount(operation: IProviderOperation): IAccountRecord {
    const record = this.require(operation.accountId);
    if (
      record.createdAt !== operation.accountCreatedAt ||
      (record.providerRevision ?? null) !== operation.expectedRevision ||
      record.provider.type !== operation.provider.type ||
      record.provider.baseUrl !== operation.provider.baseUrl ||
      record.keySource !== 'account' ||
      (record.state !== 'active' && record.state !== 'suspended')
    ) {
      throw new HostError(
        'conflict',
        'The account no longer matches the prepared provider operation',
      );
    }
    return record;
  }

  private async requireGuard(record: IAccountRecord, options?: { repair: false }): Promise<void> {
    const { guard, backend } = await this.deps.runtime.describe(options);
    if (guard.state !== 'verified') {
      throw new HostError(
        'guard-unverified',
        `The network guard is not verified${guard.detail ? ` (${guard.detail})` : ''}; refusing to start a unit`,
      );
    }
    const refusal = backendRefusal(record, backend);
    if (refusal !== undefined) throw new HostError('refused', refusal);
  }

  private async sites(replacing?: IAccountRecord): Promise<ProxySite[]> {
    const records = this.deps.store.list().filter((r) => r.id !== replacing?.id);
    if (replacing) records.push(replacing);
    const recovering = new Map(
      this.deps.store
        .listProviderOperations()
        .filter(
          (operation) => operation.status === 'running' || operation.status === 'recovery_required',
        )
        .map((operation) => [operation.accountId, operation.accountCreatedAt]),
    );
    const listed: IUnitStatus[] = this.routesWithheld ? [] : await this.deps.runtime.list();
    const units = new Map(listed.map((u) => [u.account, u]));
    const sites: ProxySite[] = [];
    for (const record of records) {
      if (record.state === 'provisioning' || record.state === 'deleting') continue;
      if (record.state === 'suspended') {
        sites.push({ kind: 'suspended', hostname: record.hostname });
        continue;
      }
      const unit = units.get(record.id);
      // A unit without a reported address (its slot is outside the pool) cannot be proxied to.
      if (
        unit?.state === 'running' &&
        unit.endpoints.host !== '' &&
        (recovering.get(record.id) !== record.createdAt || replacing?.id === record.id) &&
        !record.releaseDrain &&
        unit.releaseRevision === runtimeReleaseRevision(record) &&
        unit.providerRevision === record.providerRevision
      ) {
        const { host, guiPort, wsPort } = unit.endpoints;
        if (record.release?.current.contract === 'basic-v1') {
          sites.push({ kind: 'basic', hostname: record.hostname, upstream: host + ':' + guiPort });
          continue;
        }
        sites.push({
          kind: 'active',
          hostname: record.hostname,
          guiUpstream: `${host}:${guiPort}`,
          wsUpstream: `${host}:${wsPort}`,
        });
      } else {
        sites.push({ kind: 'unavailable', hostname: record.hostname });
      }
    }
    return sites.sort((a, b) => a.hostname.localeCompare(b.hostname));
  }

  private async applyRoutes(replacing?: IAccountRecord): Promise<void> {
    try {
      this.routesHash = (await this.deps.proxy.apply(await this.sites(replacing))).hash;
      this.routesFailed = false;
    } catch (error) {
      this.routesFailed = true;
      throw error;
    }
  }

  private nextSlot(): number {
    const used = new Set(this.deps.store.list().map((r) => r.subnetSlot));
    for (let slot = 0; slot < this.deps.config.subnetPool.slots; slot += 1) {
      if (!used.has(slot)) return slot;
    }
    throw new HostError('refused', 'The subnet pool has no free slot for another account');
  }

  private async removeEverything(record: IAccountRecord): Promise<void> {
    await this.deps.runtime.destroy(record.id);
    await this.deps.secrets.removeAccountKeys(record.id);
    await this.deps.store.remove(record.id);
    this.reconciler.forget(record.id);
    await this.releaseIfUnused(record.imageId);
    const previous = record.release?.previous?.imageId;
    if (previous && previous !== record.imageId) await this.releaseIfUnused(previous);
  }

  /** Best effort: an image that cannot be released only costs disk. */
  private async releaseIfUnused(imageId: string): Promise<void> {
    if (
      this.deps.store
        .list()
        .some((r) => r.imageId === imageId || r.release?.previous?.imageId === imageId)
    )
      return;
    await this.deps.runtime.releaseImage(imageId).catch(() => undefined);
  }

  private async pruneProviderKeys(actor: string): Promise<void> {
    try {
      await this.deps.secrets.pruneUnusedAccountKeys(this.deps.store.list(), (id) =>
        this.creations.protectsUnboundId(id),
      );
    } catch (error) {
      await this.deps.audit
        .append({
          actor,
          command: 'prune-provider-keys',
          account: null,
          result: 'failed',
          reason: scrub(errorMessage(error), this.known),
        })
        .catch(() => undefined);
    }
  }

  // ---- commands ----------------------------------------------------------------------------

  /** Removes interrupted provider checks and finishes accounts left in `provisioning` or `deleting`. */
  async recover(actor = 'startup'): Promise<string[]> {
    return this.exclusive(() => this.failClosedOnError(() => this.recoverUnfinished(actor)));
  }

  /**
   * Runs recovery that, if it throws, leaves no pass to enforce the guard. Before the error
   * propagates, every unit is stopped if the guard is unverified; nothing is started, because
   * the recorded configuration may still be unsettled.
   */
  private async failClosedOnError<T>(recovery: () => Promise<T>): Promise<T> {
    try {
      return await recovery();
    } catch (error) {
      await this.reconciler.enforceGuard();
      throw error;
    }
  }

  private async recoverUnfinished(actor: string): Promise<string[]> {
    await this.deps.runtime.recoverProviderChecks();
    await this.recoverReleaseDrains();
    await this.recoverProviderOperations();
    await this.creations.recoverPending();
    const recovered: string[] = [];
    for (const record of this.deps.store.list()) {
      if (record.state !== 'provisioning' && record.state !== 'deleting') continue;
      if (this.creations.pendingAccount(record.id)) continue;
      try {
        await this.removeEverything(record);
        recovered.push(record.id);
        await this.deps.audit.append({
          actor,
          command: 'recover',
          account: record.id,
          result: 'recovered',
          reason: `finished ${record.state} by removal`,
        });
      } catch (error) {
        await this.deps.audit.append({
          actor,
          command: 'recover',
          account: record.id,
          result: 'failed',
          reason: errorMessage(error),
        });
      }
    }
    await this.pruneProviderKeys(actor);
    if (recovered.length > 0 || this.deps.store.list().some((record) => record.releaseDrain))
      await this.applyRoutes().catch(() => undefined);
    return recovered;
  }

  add(input: IAddAccountInput, actor = DEFAULT_ACTOR): Promise<IAccountView> {
    return this.provisionAccount('add', input, actor);
  }

  ensureAccount(
    input: IAddAccountInput,
    actor = DEFAULT_ACTOR,
    authorizeNew?: () => Promise<void>,
  ): Promise<IAccountView> {
    return this.provisionAccount('ensure-account', input, actor, authorizeNew);
  }

  private provisionAccount(
    command: 'add' | 'ensure-account',
    input: IAddAccountInput,
    actor: string,
    authorizeNew?: () => Promise<void>,
  ): Promise<IAccountView> {
    const id = typeof input?.id === 'string' ? input.id : null;
    return this.command(command, id, actor, async () => {
      if (authorizeNew && !this.deps.store.get(validateAccountId(input.id))) await authorizeNew();
      return this.provisionView(await this.provisionUnlocked(command, input), input);
    });
  }

  private async provisionUnlocked(
    command: 'add' | 'ensure-account',
    input: IAddAccountInput,
    operation?: ICreationOperation,
  ): Promise<IAccountRecord> {
    this.track(input.apiKey);
    const accountId = validateAccountId(input.id);
    const stored = this.deps.store.get(accountId);
    if (!stored && !operation) this.creations.checkLegacyCreate(input);
    if (operation && stored) throw new HostError('conflict', 'The slot already has an account');
    const bound =
      input.projectBinding !== undefined ||
      input.projectId !== undefined ||
      input.maxProjectAccounts !== undefined;
    if (
      bound &&
      (typeof input.projectId !== 'string' ||
        !PROJECT_ID.test(input.projectId) ||
        typeof input.projectBinding !== 'string' ||
        !PROJECT_BINDING.test(input.projectBinding) ||
        !Number.isSafeInteger(input.maxProjectAccounts) ||
        (input.maxProjectAccounts ?? 0) <= 0 ||
        !input.release)
    ) {
      throw new HostError('invalid-input', 'Invalid project instance binding or quota');
    }
    if (
      stored &&
      (stored.projectBinding !== input.projectBinding ||
        stored.projectId !== input.projectId ||
        (stored.release?.current.id !== input.release &&
          !(stored.legacyPersonal && input.release === undefined)))
    )
      throw new HostError('conflict', 'Account exists with a different release or owner');
    if (
      !stored &&
      bound &&
      this.deps.store.list().filter((entry) => entry.projectId === input.projectId).length >=
        (input.maxProjectAccounts ?? 0)
    )
      throw new HostError('refused', 'Project instance limit reached');
    const existing = command === 'ensure-account' ? stored : undefined;
    if (existing?.state === 'provisioning' || existing?.state === 'deleting') {
      throw new HostError('busy', `Account ${accountId} is ${existing.state}`);
    }
    const requested = input.backend === undefined ? undefined : validateBackend(input.backend);
    const containerRefusal = new HostError(
      'refused',
      `The container backend is not allowed for accounts; set ${ALLOW_CONTAINER_SETTING}=true to allow it`,
    );
    if (!existing && requested === 'container' && !this.deps.config.allowContainer) {
      throw containerRefusal;
    }
    const provider = validateProvider(input.provider);
    const keySource = validateKeySource(input.keySource);
    if (keySource === 'account') {
      if (!existing || input.apiKey !== undefined) validateApiKey(input.apiKey);
    } else if (input.apiKey !== undefined) {
      throw new HostError('invalid-input', 'A model key is only accepted with key source account');
    }
    if (!existing && keySource === 'operator' && !(await this.deps.secrets.hasOperatorKey())) {
      throw new HostError(
        'refused',
        'Key source operator needs the operator-wide key to be set first',
      );
    }
    const limits = validateLimits({
      ...(existing?.limits ?? this.deps.config.defaultLimits),
      ...input.limits,
    });
    if (existing) {
      if (
        (requested !== undefined && existing.backend !== requested) ||
        existing.provider.type !== provider.type ||
        existing.provider.model !== provider.model ||
        existing.provider.baseUrl !== provider.baseUrl ||
        existing.keySource !== keySource ||
        existing.limits.memoryMb !== limits.memoryMb ||
        existing.limits.cpus !== limits.cpus ||
        existing.limits.pids !== limits.pids
      ) {
        throw new HostError(
          'conflict',
          `Account ${accountId} already exists with different settings`,
        );
      }
      if (bound && keySource === 'account' && input.apiKey !== undefined) {
        const storedKey = await this.deps.secrets.readAccountKey(
          accountId,
          existing.providerRevision,
        );
        if (!storedKey || !credentialsEqual(storedKey, input.apiKey))
          throw new HostError('conflict', 'Staged credential does not match the existing instance');
      }
      return existing;
    }
    if (stored) {
      throw new HostError('conflict', `An account named ${accountId} already exists`);
    }
    this.requireNoProviderOperation(accountId);
    const description = await this.deps.runtime.describe(operation ? { repair: false } : undefined);
    if (operation && description.guard.state !== 'verified')
      throw new HostError('guard-unverified', 'Project creation requires a verified network guard');
    if (requested !== undefined && description.backend !== requested) {
      throw new HostError(
        'refused',
        `This host runs the ${description.backend} backend, not ${requested}`,
      );
    }
    const backend = description.backend;
    if (backend === 'container' && !this.deps.config.allowContainer) throw containerRefusal;

    const release =
      input.release === undefined ? undefined : await this.catalogRelease(input.release);
    if (
      release?.contract === 'basic-v1' &&
      (provider.type !== 'openai' || !provider.model || keySource === 'none')
    )
      throw new HostError(
        'invalid-input',
        'Basic agents require an OpenAI-compatible provider, a model and a model key source',
      );
    if (!release && !this.deps.config.unitImage)
      throw new HostError('invalid-input', 'This host requires an explicit release');
    const now = this.accountCreationTime(accountId);
    const record: IAccountRecord = {
      id: accountId,
      hostname: hostnameFor(accountId, this.deps.config.baseDomain),
      backend,
      state: 'provisioning',
      provider,
      keySource,
      limits,
      subnetSlot: this.nextSlot(),
      ...(release && { release: { current: release, revision: randomUUID() } }),
      ...(input.projectId && {
        projectId: input.projectId,
        projectBinding: input.projectBinding,
      }),
      imageId:
        release?.imageId ?? (await this.deps.runtime.resolveImage(this.deps.config.unitImage)),
      createdAt: now,
      updatedAt: now,
    };
    let executing: ICreationOperation | undefined;
    if (operation) {
      if (release?.contract !== 'basic-v1' || !record.release)
        throw new HostError('conflict', 'The selected creation release is unavailable');
      executing = {
        ...operation,
        status: 'executing',
        accountCreatedAt: record.createdAt,
        releaseRevision: record.release.revision,
        updatedAt: this.timestamp(Date.parse(operation.updatedAt)),
      };
      await this.deps.store.putCreationOperation(executing, record);
    } else {
      await this.deps.store.put(record);
    }
    const spec = unitSpecOf(record, this.deps.config, this.deps.store.installId);
    let active: IAccountRecord;
    try {
      if (executing) {
        executing = { ...executing, runtimeDispatched: true };
        // Persist the point of no automatic compensation before changing secrets or runtime objects.
        await this.deps.store.putCreationOperation(executing);
      }
      if (release?.contract === 'basic-v1') await this.deps.secrets.createAgentToken(accountId);
      await this.deps.runtime.provision(spec);
      if (keySource === 'account')
        await this.deps.secrets.writeAccountKey(accountId, input.apiKey ?? '');
      if (executing) await this.deps.secrets.syncForCreation();
      await this.requireGuard(record);
      const secrets = await this.deps.secrets.resolve(record);
      this.track(secrets.modelApiKey);
      this.track(secrets.agentToken);
      if (
        executing &&
        (!secrets.modelApiKey ||
          !input.apiKey ||
          !credentialsEqual(secrets.modelApiKey, input.apiKey))
      )
        throw new HostError(
          'conflict',
          'The provisioned credential differs from the committed key',
        );
      await this.deps.runtime.start(spec, secrets);
      active = {
        ...record,
        state: 'active',
        updatedAt: this.timestamp(Date.parse(record.createdAt)),
      };
      if (executing) {
        await this.deps.runtime.inspectBasicGeneration(spec, secrets);
        const proof = await this.deps.secrets.credentialProof(record, input.apiKey!);
        // If the final write commits but its acknowledgement is lost, reconcile must refresh the proxy.
        this.routesFailed = true;
        await this.deps.store.putCreationOperation(
          {
            ...executing,
            ...proof,
            status: 'committed',
            updatedAt: this.timestamp(Date.parse(executing.updatedAt)),
          },
          active,
        );
      } else {
        await this.applyRoutes(active);
        await this.deps.store.put(active);
      }
    } catch (error) {
      if (operation) throw error;
      await this.rollBack(record);
      throw error;
    }
    if (operation) await this.applyRoutes();
    return active;
  }

  protectCreationProjects(
    projectIds: string[],
    actor = DEFAULT_ACTOR,
    authenticate?: () => Promise<void>,
  ): Promise<void> {
    if (projectIds.every((id) => this.deps.store.isCreationProjectProtected(id)))
      return Promise.resolve();
    return this.command(
      'protect-creation-projects',
      null,
      actor,
      () => this.deps.store.protectCreationProjects(projectIds),
      authenticate,
    );
  }

  getCreationSlotGeneration(
    projectId: string,
    binding: string,
    actor = DEFAULT_ACTOR,
    authenticate?: () => Promise<void>,
  ): Promise<number> {
    return this.command(
      'get-creation-slot',
      null,
      actor,
      async () => {
        this.creations.requireProject(projectId);
        return this.deps.store.getCreationSlotGeneration(projectId, binding);
      },
      authenticate,
    );
  }

  advanceCreationSlot(
    projectId: string,
    binding: string,
    expectedGeneration: number,
    actor = DEFAULT_ACTOR,
    authenticate?: () => Promise<void>,
  ): Promise<number> {
    return this.command(
      'advance-creation-slot',
      null,
      actor,
      async () => {
        this.creations.requireProject(projectId);
        await this.creations.requireEmpty(binding);
        return this.deps.store.advanceCreationSlot(projectId, binding, expectedGeneration);
      },
      authenticate,
    );
  }

  getCreationOperation(
    projectId: string,
    operationId: string,
    binding: string,
    actor = DEFAULT_ACTOR,
    authenticate?: () => Promise<void>,
  ): Promise<ICreationOperation> {
    return this.command(
      'get-creation-operation',
      null,
      actor,
      async () => {
        this.creations.requireProject(projectId);
        const operation = this.deps.store.getCreationOperation(projectId, operationId);
        if (!operation || creationBinding(operation) !== binding)
          throw new HostError('not-found', 'No such creation operation');
        return operation;
      },
      authenticate,
    );
  }

  prepareCreation(
    intent: ICreationIntent,
    actor = DEFAULT_ACTOR,
    authorize?: () => Promise<void>,
    authenticate?: () => Promise<void>,
  ): Promise<ICreationOperation> {
    return this.command(
      'prepare-creation',
      null,
      actor,
      () => this.creations.prepare(intent, authorize),
      authenticate,
    );
  }

  executeCreation(
    intent: ICreationIntent,
    input: Omit<IAddAccountInput, 'apiKey'>,
    readStagedKey: () => Promise<string>,
    actor = DEFAULT_ACTOR,
    authenticate?: () => Promise<void>,
  ): Promise<ICreationOperation> {
    return this.command(
      'execute-creation',
      null,
      actor,
      () => this.creations.execute(intent, input, readStagedKey),
      authenticate,
    );
  }

  cancelCreation(
    intent: ICreationIntent,
    actor = DEFAULT_ACTOR,
    authenticate?: () => Promise<void>,
  ): Promise<ICreationOperation> {
    return this.command(
      'cancel-creation',
      null,
      actor,
      () => this.creations.cancel(intent),
      authenticate,
    );
  }

  private async provisionView(
    record: IAccountRecord,
    input: IAddAccountInput,
  ): Promise<IAccountView> {
    const view = await this.view(record);
    if (
      record.projectBinding &&
      record.release?.current.contract === 'basic-v1' &&
      record.keySource === 'account' &&
      input.apiKey !== undefined
    ) {
      view.confirmedCredential = await this.deps.secrets.credentialProof(record, input.apiKey);
    }
    return view;
  }

  /** Removes a half-made account. If the unit cannot be removed, the record stays for recovery. */
  private async rollBack(record: IAccountRecord): Promise<void> {
    try {
      await this.removeEverything(record);
    } catch (error) {
      throw new HostError(
        'runtime-failed',
        `Adding ${record.id} failed and cleanup is incomplete (${errorMessage(error)}); ` +
          'the account stays in provisioning and is removed at the next start',
      );
    }
    await this.applyRoutes().catch(() => undefined);
  }

  async suspend(id: string, actor = DEFAULT_ACTOR): Promise<IAccountView> {
    return this.command('suspend', id, actor, async () => {
      const record = this.require(id);
      this.requireNoProviderOperation(id);
      if (record.state === 'provisioning' || record.state === 'deleting') {
        throw new HostError('busy', `Account ${id} is ${record.state}`);
      }
      const suspended: IAccountRecord = {
        ...record,
        state: 'suspended',
        updatedAt: this.timestamp(),
      };
      await this.deps.store.put(suspended);
      await this.applyRoutes();
      await this.deps.runtime.stop(id).catch((error: unknown) => {
        if (error instanceof RuntimePortError && error.code === 'unknown-account') return;
        throw error;
      });
      return this.view(suspended);
    });
  }

  async resume(id: string, actor = DEFAULT_ACTOR): Promise<IAccountView> {
    return this.command('resume', id, actor, async () => {
      const record = this.require(id);
      this.requireNoProviderOperation(id);
      if (record.state === 'provisioning' || record.state === 'deleting') {
        throw new HostError('busy', `Account ${id} is ${record.state}`);
      }
      await this.requireGuard(record);
      const secrets = await this.deps.secrets.resolve(record);
      this.track(secrets.modelApiKey);
      const spec = unitSpecOf(record, this.deps.config, this.deps.store.installId);
      await this.deps.runtime.provision(spec);
      await this.deps.runtime.start(spec, secrets);
      const active: IAccountRecord = { ...record, state: 'active', updatedAt: this.timestamp() };
      await this.deps.store.put(active);
      await this.applyRoutes();
      return this.view(active);
    });
  }

  async changeProvider(
    id: string,
    input: IChangeProviderInput,
    actor = DEFAULT_ACTOR,
  ): Promise<IAccountView> {
    return this.command('change-provider', id, actor, async () => {
      this.track(input.apiKey);
      this.track(input.probeApiKey);
      const record = this.require(id);
      if (record.release?.current.contract === 'basic-v1')
        throw new HostError('refused', 'This agent contract does not support provider migration');
      this.requireNoProviderOperation(id);
      if (record.state === 'provisioning' || record.state === 'deleting') {
        throw new HostError('busy', `Account ${id} is ${record.state}`);
      }
      if (input.expectedRevision !== null && !PROVIDER_REVISION.test(input.expectedRevision)) {
        throw new HostError('invalid-input', 'Invalid expected provider revision');
      }
      const provider = validateProvider(input.provider);
      if (provider.model === undefined) {
        throw new HostError('invalid-input', 'A provider change requires a model');
      }
      const nextKey = input.apiKey === undefined ? undefined : validateApiKey(input.apiKey);
      const probeKey =
        input.probeApiKey === undefined ? undefined : validateApiKey(input.probeApiKey);
      if (probeKey !== undefined && /\s/u.test(probeKey)) {
        throw new HostError('invalid-input', 'The probe key must not contain whitespace');
      }
      const sameProvider =
        provider.type === record.provider.type && provider.baseUrl === record.provider.baseUrl;
      const replay =
        sameProvider &&
        provider.model === record.provider.model &&
        (nextKey === undefined ||
          (record.keySource === 'account' &&
            nextKey === (await this.deps.secrets.readAccountKey(id, record.providerRevision))));
      if (replay && probeKey === undefined) return this.view(record);
      if (!replay && input.expectedRevision !== (record.providerRevision ?? null)) {
        throw new HostError('conflict', 'The account provider changed; read its current revision');
      }
      const providerUrl = provider.baseUrl === undefined ? undefined : new URL(provider.baseUrl);
      if (providerUrl !== undefined && (providerUrl.search !== '' || providerUrl.hash !== '')) {
        throw new HostError('invalid-input', 'A provider URL must not contain a query or fragment');
      }
      if (
        probeKey !== undefined &&
        (!sameProvider || provider.type !== 'openai' || providerUrl?.protocol !== 'https:')
      ) {
        throw new HostError(
          'invalid-input',
          'A probe key requires the account’s existing OpenAI HTTPS endpoint',
        );
      }
      if (!sameProvider && record.keySource !== 'none' && nextKey === undefined) {
        throw new HostError(
          'invalid-input',
          'Changing the provider or endpoint requires a new account key',
        );
      }
      const previousSecrets = await this.deps.secrets.resolve(record);
      this.track(previousSecrets.modelApiKey);
      if (!sameProvider && nextKey !== undefined && nextKey === previousSecrets.modelApiKey) {
        throw new HostError(
          'invalid-input',
          'The current key cannot be reused with a different provider or endpoint',
        );
      }
      const keySource = nextKey === undefined ? record.keySource : 'account';
      const candidateSecrets = nextKey === undefined ? previousSecrets : { modelApiKey: nextKey };
      if (probeKey !== undefined) {
        if (keySource !== 'account' || candidateSecrets.modelApiKey === undefined) {
          throw new HostError('invalid-input', 'A probe key requires a separate account model key');
        }
        // The HTTP client strips outer whitespace when putting these keys in a bearer header.
        if (
          probeKey === previousSecrets.modelApiKey?.trim() ||
          probeKey === candidateSecrets.modelApiKey.trim()
        ) {
          throw new HostError(
            'invalid-input',
            'The probe key must differ from the account’s model keys',
          );
        }
      }
      if (replay) return this.view(record);
      await this.requireGuard(record);

      const revision = randomUUID();
      const candidate: IAccountRecord = {
        ...record,
        provider,
        providerRevision: revision,
        keySource,
      };
      try {
        if (candidate.keySource === 'account' && candidateSecrets.modelApiKey !== undefined) {
          await this.deps.secrets.writeAccountKey(id, candidateSecrets.modelApiKey, revision);
        }
        await this.deps.store.enableProviderRevisions();
        const verified = await this.verifyProviderChange(record, candidate, actor, {
          previous: previousSecrets,
          candidate: candidateSecrets,
          probe: probeKey === undefined ? candidateSecrets : { modelApiKey: probeKey },
        });
        return this.view(verified);
      } finally {
        await this.pruneProviderKeys(actor);
      }
    });
  }

  async prepareProviderOperation(
    id: string,
    operationId: string,
    input: IPrepareProviderOperationInput,
    actor = DEFAULT_ACTOR,
  ): Promise<IProviderOperation> {
    return this.command('prepare-provider-operation', id, actor, async () => {
      const existing = this.findProviderOperation(id, operationId);
      if (existing !== undefined) {
        this.assertProviderOperationIntent(existing, input);
        return existing;
      }
      const record = this.require(id);
      this.requireNoProviderOperation(id);
      const prepared = this.newProviderOperation(record, operationId, input, 'prepared');
      await this.deps.store.putProviderOperation(prepared);
      return prepared;
    });
  }

  private assertProviderOperationIntent(
    operation: IProviderOperation,
    input: IPrepareProviderOperationInput,
  ): void {
    if (
      operation.expectedRevision !== input.expectedRevision ||
      operation.provider.model !== input.model ||
      (input.accountCreatedAt !== undefined &&
        operation.accountCreatedAt !== input.accountCreatedAt)
    ) {
      throw new HostError('conflict', 'This provider operation ID already has different inputs');
    }
  }

  private newProviderOperation(
    record: IAccountRecord,
    operationId: string,
    input: IPrepareProviderOperationInput,
    status: 'prepared' | 'cancelled',
  ): IProviderOperation {
    if (record.release?.current.contract === 'basic-v1')
      throw new HostError('refused', 'This agent contract does not support provider migration');
    if (input.accountCreatedAt !== undefined && input.accountCreatedAt !== record.createdAt) {
      throw new HostError('conflict', 'The account was replaced; read its current creation time');
    }
    if (record.state !== 'active' && record.state !== 'suspended') {
      throw new HostError('busy', `Account ${record.id} is ${record.state}`);
    }
    if (record.keySource !== 'account') {
      throw new HostError('refused', 'A provider operation requires an account model key');
    }
    if (input.expectedRevision !== null && !PROVIDER_REVISION.test(input.expectedRevision)) {
      throw new HostError('invalid-input', 'Invalid expected provider revision');
    }
    if (input.expectedRevision !== (record.providerRevision ?? null)) {
      throw new HostError('conflict', 'The account provider changed; read its current revision');
    }
    const provider = validateProvider({ ...record.provider, model: input.model });
    if (provider.model === undefined || provider.model.trim() === '') {
      throw new HostError('invalid-input', 'A provider operation requires a model');
    }
    if (provider.baseUrl !== undefined) {
      const url = new URL(provider.baseUrl);
      if (url.search !== '' || url.hash !== '') {
        throw new HostError('invalid-input', 'A provider URL must not contain a query or fragment');
      }
    }
    const now = this.timestamp(Date.parse(record.createdAt));
    return {
      accountId: record.id,
      operationId,
      accountCreatedAt: record.createdAt,
      expectedRevision: input.expectedRevision,
      candidateRevision: randomUUID(),
      provider: { ...provider, model: provider.model },
      status,
      createdAt: now,
      updatedAt: now,
      ...(status === 'cancelled' && { providerRevision: input.expectedRevision, changed: false }),
    };
  }

  async executeProviderOperation(
    id: string,
    operationId: string,
    input: IExecuteProviderOperationInput,
    actor = DEFAULT_ACTOR,
  ): Promise<IProviderOperation> {
    return this.command('execute-provider-operation', id, actor, async () => {
      this.track(input.probeApiKey);
      const operation = this.requireProviderOperation(id, operationId);
      if (operation.status !== 'prepared') return operation;
      const record = this.providerOperationAccount(operation);
      if (operation.provider.model === record.provider.model) {
        const unchanged: IProviderOperation = {
          ...operation,
          status: 'committed',
          providerRevision: operation.expectedRevision,
          changed: false,
          updatedAt: this.timestamp(Date.parse(operation.updatedAt)),
        };
        await this.deps.store.putProviderOperation(unchanged);
        return unchanged;
      }

      const modelKey = (await this.deps.secrets.resolve(record)).modelApiKey;
      if (modelKey === undefined)
        throw new HostError('secret-missing', 'The account model key is missing');
      this.track(modelKey);
      const probeKey =
        input.probeApiKey === undefined ? modelKey : validateApiKey(input.probeApiKey);
      if (input.probeApiKey !== undefined) {
        if (/\s/u.test(probeKey)) {
          throw new HostError('invalid-input', 'The probe key must not contain whitespace');
        }
        const { type, baseUrl } = operation.provider;
        if (type !== 'openai' || baseUrl === undefined || new URL(baseUrl).protocol !== 'https:') {
          throw new HostError(
            'invalid-input',
            'A probe key requires the account’s existing OpenAI HTTPS endpoint',
          );
        }
        if (probeKey === modelKey.trim()) {
          throw new HostError(
            'invalid-input',
            'The probe key must differ from the account’s model key',
          );
        }
      }
      try {
        return await this.runProviderOperation(operation, record, modelKey, probeKey, actor);
      } finally {
        await this.pruneProviderKeys(actor);
      }
    });
  }

  /**
   * Closes the unit to new work for another lease and says whether nothing is in flight. Repeating
   * it renews the lease, so a caller polls until the answer is idle and then executes.
   */
  async drainProviderOperation(
    id: string,
    operationId: string,
    actor = DEFAULT_ACTOR,
  ): Promise<IProviderOperationDrain> {
    return this.command('drain-provider-operation', id, actor, async () => {
      const operation = this.requireProviderOperation(id, operationId);
      if (isTerminalProviderOperationStatus(operation.status)) {
        throw new HostError('conflict', 'The provider operation has already finished');
      }
      if (operation.status !== 'prepared') {
        throw new HostError('busy', 'The provider operation has already started');
      }
      const record = this.providerOperationAccount(operation);
      // The same model commits without touching the unit, so there is nothing to wait for.
      if (operation.provider.model === record.provider.model) return { state: 'idle' };
      return { state: (await this.maintenance.drain(record.id, operationId)).state };
    });
  }

  async getProviderOperation(
    id: string,
    operationId: string,
    actor = DEFAULT_ACTOR,
  ): Promise<IProviderOperation> {
    let operation: IProviderOperation | undefined;
    try {
      operation = this.requireProviderOperation(id, operationId);
      return operation;
    } finally {
      // Read the durable store snapshot without waiting on a provider request in the mutation queue.
      await this.deps.audit
        .append({
          actor,
          command: 'get-provider-operation',
          account: operation?.accountId ?? null,
          result: operation === undefined ? 'refused' : 'ok',
          reason: operation === undefined ? 'Provider operation lookup refused' : null,
        })
        .catch(() => undefined);
    }
  }

  async cancelProviderOperation(
    id: string,
    operationId: string,
    input?: ICancelProviderOperationInput,
    actor = DEFAULT_ACTOR,
  ): Promise<IProviderOperation> {
    return this.command('cancel-provider-operation', id, actor, async () => {
      const operation = this.findProviderOperation(id, operationId);
      if (operation === undefined) {
        if (input === undefined)
          throw new HostError('not-found', 'No provider operation with that ID');
        const cancelled = this.newProviderOperation(
          this.require(id),
          operationId,
          input,
          'cancelled',
        );
        await this.deps.store.putProviderOperation(cancelled);
        return cancelled;
      }
      if (input !== undefined) this.assertProviderOperationIntent(operation, input);
      if (isTerminalProviderOperationStatus(operation.status)) return operation;
      if (operation.status !== 'prepared') {
        throw new HostError('busy', 'The provider operation has already started');
      }
      const cancelled: IProviderOperation = {
        ...operation,
        status: 'cancelled',
        updatedAt: this.timestamp(Date.parse(operation.updatedAt)),
      };
      await this.deps.store.putProviderOperation(cancelled);
      // A drain may have closed the unit to new work; reopen it now rather than when the lease ends.
      await this.maintenance.resume(operation.accountId, operationId);
      return cancelled;
    });
  }

  private async runProviderOperation(
    prepared: IProviderOperation,
    previous: IAccountRecord,
    modelKey: string,
    probeKey: string,
    actor: string,
  ): Promise<IProviderOperation> {
    const { config, runtime, secrets, store } = this.deps;
    const candidate: IAccountRecord = {
      ...previous,
      provider: prepared.provider,
      providerRevision: prepared.candidateRevision,
    };
    let operation = prepared;
    let reason: TProviderOperationReason = 'runtime_failed';
    let committed: IProviderOperation;
    try {
      await this.drainAndStop(previous, prepared.operationId, actor, async () => {
        const running: IProviderOperation = {
          ...prepared,
          status: 'running',
          updatedAt: this.timestamp(Date.parse(prepared.updatedAt)),
        };
        await store.putProviderOperation(running);
        operation = running;
        await this.applyRoutes();
      });
    } catch (error) {
      // Until the unit was proven idle and the operation marked, nothing was written or stopped.
      if (operation === prepared) throw error;
      return this.rollbackProviderOperation(operation, reason);
    }
    try {
      await this.requireGuard(previous);
      await secrets.writeAccountKey(previous.id, modelKey, prepared.candidateRevision);
      const spec = unitSpecOf(candidate, config, store.installId);
      await runtime.provision(spec);
      reason = 'verification_failed';
      await runtime.verifyProvider(spec, { modelApiKey: probeKey });
      reason = 'candidate_start_failed';
      if (previous.state === 'active') {
        await runtime.start(spec, { modelApiKey: modelKey });
      }
      await this.assertProviderUnit(candidate);
      const now = this.timestamp(Date.parse(operation.updatedAt));
      committed = {
        ...operation,
        status: 'committed',
        providerRevision: operation.candidateRevision,
        changed: true,
        updatedAt: now,
      };
      reason = 'runtime_failed';
      await store.putProviderOperation(committed, { ...candidate, updatedAt: now });
    } catch {
      return this.rollbackProviderOperation(operation, reason);
    }
    await this.applyRoutes().catch(() => undefined);
    return committed;
  }

  private async providerUnitMatches(record: IAccountRecord): Promise<boolean> {
    const unit = await this.deps.runtime.inspect(record.id).catch((error: unknown) => {
      if (error instanceof RuntimePortError && error.code === 'unknown-account') return undefined;
      throw error;
    });
    if (unit === undefined) return false;
    return record.state === 'suspended'
      ? unit.state === 'stopped' || unit.state === 'provisioned'
      : unit.state === 'running' &&
          unit.healthy &&
          unit.keyConfigured &&
          unit.imageId === record.imageId &&
          unit.providerRevision === record.providerRevision;
  }

  private async assertProviderUnit(record: IAccountRecord): Promise<void> {
    if (!(await this.providerUnitMatches(record))) {
      throw new HostError('runtime-failed', 'The provider unit could not be verified');
    }
  }

  private async rollbackProviderOperation(
    operation: IProviderOperation,
    reason: TProviderOperationReason,
  ): Promise<IProviderOperation> {
    const { config, runtime, secrets, store } = this.deps;
    const recovery: IProviderOperation = {
      ...operation,
      status: 'recovery_required',
      reason,
      updatedAt: this.timestamp(Date.parse(operation.updatedAt)),
    };
    await store.putProviderOperation(recovery);
    try {
      const previous = this.providerOperationAccount(recovery);
      await runtime.recoverProviderChecks();
      if (previous.state === 'active') {
        try {
          await this.requireGuard(previous);
        } catch (error) {
          await this.stopUnit(previous.id);
          throw error;
        }
      }
      if (!(await this.providerUnitMatches(previous))) {
        await this.stopUnit(previous.id);
        if (previous.state === 'active') {
          const credentials = await secrets.resolve(previous);
          const spec = unitSpecOf(previous, config, store.installId);
          await runtime.provision(spec);
          await runtime.start(spec, credentials);
        }
      }
      await this.assertProviderUnit(previous);
      await this.applyRoutes(previous);
      const rolledBack: IProviderOperation = {
        ...recovery,
        status: 'rolled_back',
        providerRevision: operation.expectedRevision,
        changed: false,
        updatedAt: this.timestamp(Date.parse(recovery.updatedAt)),
      };
      await store.putProviderOperation(rolledBack);
      return rolledBack;
    } catch {
      await this.applyRoutes().catch(() => undefined);
      return recovery;
    }
  }

  private async recoverProviderOperations(): Promise<boolean> {
    const operations = this.deps.store
      .listProviderOperations()
      .filter(
        (operation) => operation.status === 'running' || operation.status === 'recovery_required',
      );
    for (const operation of operations) {
      await this.rollbackProviderOperation(operation, operation.reason ?? 'interrupted');
    }
    return operations.length > 0;
  }

  private async verifyProviderChange(
    previous: IAccountRecord,
    candidate: IAccountRecord,
    actor: string,
    credentials: { previous: IUnitSecrets; candidate: IUnitSecrets; probe: IUnitSecrets },
  ): Promise<IAccountRecord> {
    const { id, state } = previous;
    const { runtime, config, store } = this.deps;
    let committed: IAccountRecord | undefined;
    let stopping = false;
    const operationId = randomUUID();
    try {
      await this.drainAndStop(previous, operationId, actor, async () => {
        stopping = true;
      });
      await this.applyRoutes();
      const spec = unitSpecOf(candidate, config, store.installId);
      await runtime.provision(spec);
      await runtime.verifyProvider(spec, credentials.probe);
      const verified = { ...candidate, updatedAt: this.timestamp() };
      await store.put(verified);
      committed = verified;
      if (state === 'active') await runtime.start(spec, credentials.candidate);
    } catch (error) {
      // A unit that was never proven idle was not touched: its refusal stands as it is, and
      // nobody will renew this attempt's lease, so the unit is reopened now.
      if (!stopping) {
        await this.maintenance.resume(id, operationId);
        throw error;
      }
      const reason = errorMessage(error);
      try {
        if (committed !== undefined) await store.put(previous);
        // A unit still running as recorded (it would not stop) is left alone.
        if (!(await this.providerUnitMatches(previous))) {
          await this.stopUnit(id);
          if (state === 'active') {
            const old = unitSpecOf(previous, config, store.installId);
            await runtime.provision(old);
            await runtime.start(old, credentials.previous);
          }
        }
      } catch (rollback) {
        throw new HostError(
          'runtime-failed',
          `Changing the provider failed (${reason}) and the previous unit could not be restored (${errorMessage(rollback)}). Reconcile will restore the recorded configuration.`,
        );
      } finally {
        await this.applyRoutes().catch(() => undefined);
      }
      if (error instanceof HostError && error.code.startsWith('unit-')) throw error;
      const outcome =
        state === 'active'
          ? 'the previous provider is running again'
          : 'the account remains suspended';
      throw new HostError('runtime-failed', `Changing the provider failed (${reason}); ${outcome}`);
    }
    await this.applyRoutes().catch(() => undefined);
    return committed;
  }

  private async catalogRelease(id: string): Promise<IAgentRelease> {
    const entry =
      this.deps.config.releaseCatalog?.find((r) => r.id === id) ??
      (await loadPublishedRelease(this.deps.config.stateDir, id));
    if (!entry) throw new HostError('invalid-input', 'Unknown release in the operator catalog');
    if ((await this.deps.runtime.resolveImage(entry.imageId)) !== entry.imageId)
      throw new HostError('conflict', 'The installed image does not match its release');
    await pinDefinition(this.deps.config.stateDir, entry);
    return entry;
  }

  projectAttestation(
    id: string,
    binding: string,
    actor = DEFAULT_ACTOR,
    expectedReleaseRevision?: string,
  ): Promise<IProjectAttestation> {
    return this.command('project-attestation', id, actor, async () => {
      const record = this.require(id);
      if (
        !record.projectId ||
        !record.projectBinding ||
        record.projectBinding !== binding ||
        record.release?.current.contract !== 'basic-v1'
      )
        throw new HostError('not-found', 'No such project agent');
      if (
        expectedReleaseRevision !== undefined &&
        expectedReleaseRevision !== record.release.revision
      )
        throw new HostError('conflict', 'The release revision changed');
      if (record.state !== 'active' || record.releaseDrain)
        throw new HostError('busy', 'Agent is unavailable');
      const modelId = record.provider.model;
      if (!modelId?.trim()) throw new HostError('busy', 'The configured model is unavailable');
      this.requireNoProviderOperation(id);
      await this.requireGuard(record, { repair: false });
      const secrets = await this.deps.secrets.resolve(record);
      if (!secrets.modelApiKey)
        throw new HostError('busy', 'The current model credential is unavailable');
      this.track(secrets.modelApiKey);
      this.track(secrets.agentToken);
      // Never publish a partially redacted identifier as a verified release or model.
      const publicIds = [record.release.current.id, record.provider.type, modelId];
      const privateOrigin = record.provider.baseUrl && new URL(record.provider.baseUrl).origin;
      const privateValues = [secrets.modelApiKey, secrets.agentToken, record.provider.baseUrl];
      if (
        privateValues.some((value) => value && publicIds.some((id) => id.includes(value))) ||
        (privateOrigin && modelId.toLowerCase().includes(privateOrigin.toLowerCase()))
      )
        throw new HostError('busy', 'The runtime identifiers cannot be attested');
      const spec = unitSpecOf(record, this.deps.config, this.deps.store.installId);
      const process = await this.deps.runtime.inspectBasicGeneration(spec, secrets);
      return {
        id: record.id,
        releaseId: record.release.current.id,
        providerType: record.provider.type,
        modelId,
        projectId: record.projectId,
        projectBinding: record.projectBinding,
        releaseRevision: record.release.revision,
        providerRevision: record.providerRevision ?? null,
        createdAt: record.createdAt,
        imageId: record.imageId,
        ...(await this.deps.secrets.credentialProof(record, secrets.modelApiKey)),
        runtimeGeneration: await this.deps.secrets.processProof(id, process),
        observedAt: this.timestamp(),
        state: 'ready',
        guard: 'verified',
      };
    });
  }

  sessionSigningKey(
    id: string,
    projectBinding: string,
    actor = DEFAULT_ACTOR,
    expectedReleaseRevision?: string,
  ): Promise<{ key: string; url: string }> {
    return this.command('session-ticket', id, actor, async () => {
      const record = this.require(id);
      if (
        !record.projectBinding ||
        record.projectBinding !== projectBinding ||
        record.release?.current.contract !== 'basic-v1'
      )
        throw new HostError('not-found', 'No such project agent');
      if (
        expectedReleaseRevision !== undefined &&
        record.release.revision !== expectedReleaseRevision
      )
        throw new HostError('conflict', 'The release revision changed');
      if (record.state !== 'active' || record.releaseDrain)
        throw new HostError('busy', 'Agent is unavailable');
      await this.requireGuard(record);
      const unit = await this.deps.runtime.inspect(id);
      if (
        !unit.healthy ||
        unit.state !== 'running' ||
        unit.imageId !== record.imageId ||
        unit.releaseRevision !== record.release.revision
      )
        throw new HostError('busy', 'Agent is not ready');
      return {
        key: await this.deps.secrets.agentToken(id, record.release.revision),
        url: publicOrigin(this.deps.config, record.hostname),
      };
    });
  }

  setRelease(
    id: string,
    target: string,
    expectedRevision: string | null,
    actor = DEFAULT_ACTOR,
    expectedProjectBinding?: string,
  ): Promise<IAccountView> {
    return this.changeRelease(id, target, expectedRevision, actor, expectedProjectBinding);
  }

  rollbackRelease(
    id: string,
    expectedRevision: string,
    actor = DEFAULT_ACTOR,
    expectedProjectBinding?: string,
  ): Promise<IAccountView> {
    return this.changeRelease(id, undefined, expectedRevision, actor, expectedProjectBinding);
  }

  private async releaseView(record: IAccountRecord): Promise<IAccountView> {
    if (this.routesFailed || this.routesHash === null) await this.applyRoutes();
    return this.view(record);
  }

  private changeRelease(
    id: string,
    target: string | undefined,
    expected: string | null,
    actor: string,
    expectedBinding?: string,
  ): Promise<IAccountView> {
    const action = target === undefined ? 'rollback' : 'set';
    return this.command('release-' + action, id, actor, async () => {
      const record = this.require(id);
      if (expectedBinding !== undefined && record.projectBinding !== expectedBinding)
        throw new HostError('not-found', 'No such project agent');
      this.requireNoProviderOperation(id);
      if (record.state !== 'active' && record.state !== 'suspended')
        throw new HostError('busy', 'Account is changing');
      const installed = record.release;
      if ((installed?.revision ?? null) !== expected) {
        if (expected === null && installed?.adopted && installed.current.id === target)
          return this.releaseView(record);
        if (
          installed?.lastChange?.revision === expected &&
          installed.lastChange.action === action &&
          (action === 'rollback' || installed.current.id === target)
        )
          return this.releaseView(record);
        throw new HostError('conflict', 'The release revision changed; read the current instance');
      }
      const next = target === undefined ? installed?.previous : await this.catalogRelease(target);
      if (!next) throw new HostError('conflict', 'No previous release to roll back to');
      if (!installed) {
        if (
          next.contract !== 'personal-v1' ||
          next.stateSchema !== 'personal-v1' ||
          next.imageId !== record.imageId
        )
          throw new HostError(
            'conflict',
            'First adopt a personal release matching the current image and state schema',
          );
        // Adoption records ownership without touching the live unit. The first revision has no runtime label.
        const adopted = {
          ...record,
          legacyPersonal: true as const,
          release: { current: next, revision: randomUUID(), adopted: true as const },
        };
        await this.deps.store.put(adopted);
        return this.view(adopted);
      }
      if (installed.current.id === next.id) return this.releaseView(record);
      if (!sameLineage(installed.current, next))
        throw new HostError(
          'conflict',
          'Release lineage, runtime contract and state schema must match',
        );
      if (record.state === 'active' && next.contract === 'personal-v1')
        throw new HostError(
          'refused',
          'Suspend the personal agent in a maintenance window before changing releases',
        );
      await this.requireGuard(record);
      if ((await this.deps.runtime.resolveImage(next.imageId)) !== next.imageId)
        throw new HostError('conflict', 'Release image unavailable');
      const operationId = randomUUID();
      let pending: IAccountRecord = { ...record, releaseDrain: operationId };
      await this.deps.store.put(pending);
      const candidate = {
        ...record,
        imageId: next.imageId,
        updatedAt: this.timestamp(),
        release: {
          current: next,
          previous: installed.current,
          revision: randomUUID(),
          lastChange: { revision: installed.revision, action } as const,
        },
      };
      try {
        const previousSpec = unitSpecOf(record, this.deps.config, this.deps.store.installId);
        if (record.state === 'active')
          await this.deps.runtime.releaseFence(previousSpec, operationId, 'drain');
        pending = { ...pending, releaseStopping: true, releaseCandidateImage: next.imageId };
        await this.deps.store.put(pending);
        await this.applyRoutes();
        await this.stopUnit(id);
        const spec = unitSpecOf(candidate, this.deps.config, this.deps.store.installId);
        const secrets = await this.deps.secrets.resolve(candidate);
        await this.deps.runtime.provision(spec);
        const unit = await this.deps.runtime.start(spec, secrets);
        if (
          !unit.healthy ||
          unit.imageId !== next.imageId ||
          unit.releaseRevision !== spec.releaseRevision
        )
          throw new HostError('runtime-failed', 'The candidate release is not healthy');
        if (record.state === 'suspended') await this.stopUnit(id);
        await this.deps.store.put(candidate);
      } catch (error) {
        await this.restoreRelease(pending);
        throw error;
      }
      await this.applyRoutes();
      if (installed.previous) await this.releaseIfUnused(installed.previous.imageId);
      return this.view(candidate);
    });
  }

  private async restoreRelease(pending: IAccountRecord): Promise<void> {
    const {
      releaseDrain: operationId,
      releaseStopping,
      releaseCandidateImage,
      ...record
    } = pending;
    if (!operationId) return;
    const runtime = this.deps.runtime;
    if (record.state === 'suspended') await this.stopUnit(record.id);
    else {
      await this.requireGuard(record);
      const spec = unitSpecOf(record, this.deps.config, this.deps.store.installId);
      const unit = await runtime.inspect(record.id).catch((error: unknown) => {
        if (error instanceof RuntimePortError && error.code === 'unknown-account') return undefined;
        throw error;
      });
      if (
        !releaseStopping &&
        unit?.state === 'running' &&
        unit.imageId === spec.image &&
        unit.releaseRevision === spec.releaseRevision
      ) {
        await runtime.releaseFence(spec, operationId, 'resume');
      } else {
        await this.stopUnit(record.id);
        await runtime.provision(spec);
        await runtime.start(spec, await this.deps.secrets.resolve(record));
      }
    }
    await this.deps.store.put(record);
    if (releaseCandidateImage) await this.releaseIfUnused(releaseCandidateImage);
    await this.applyRoutes();
  }

  private async recoverReleaseDrains(): Promise<IReconcileReport['failed']> {
    const failed: IReconcileReport['failed'] = [];
    for (const record of this.deps.store.list()) {
      if (!record.releaseDrain) continue;
      try {
        await this.restoreRelease(record);
      } catch {
        failed.push({ account: record.id, reason: 'Release recovery is pending' });
      }
    }
    return failed;
  }

  /**
   * Moves one account, or every account, to the image the configured unit image names now. The new
   * image is recorded only after its unit is healthy; otherwise the unit is started again from the
   * previous image and the command fails, so nothing is left half-upgraded.
   */
  async upgrade(target: string | { all: true }, actor = DEFAULT_ACTOR): Promise<IUpgradeResult> {
    const single = typeof target === 'string' ? target : null;
    return this.command('upgrade', single, actor, async () => {
      const records = single === null ? this.deps.store.list() : [this.require(single)];
      for (const record of records) if (!record.release) this.requireNoProviderOperation(record.id);
      const result: IUpgradeResult = {
        target: await this.deps.runtime.resolveImage(this.deps.config.unitImage),
        moved: [],
        current: [],
        skipped: [],
      };
      for (const record of records) {
        if (record.release) {
          if (single)
            throw new HostError('refused', 'This account requires an explicit release change');
          result.skipped.push({ id: record.id, reason: 'managed release' });
          continue;
        }
        if (record.state === 'provisioning' || record.state === 'deleting') {
          throw new HostError('busy', `Account ${record.id} is ${record.state}`);
        }
        if (record.state === 'suspended') {
          if (single !== null) {
            throw new HostError(
              'refused',
              `Account ${record.id} is suspended; resume it first, so the new image can be proven healthy`,
            );
          }
          result.skipped.push({ id: record.id, reason: 'suspended; resume it first' });
          continue;
        }
        if (record.imageId === result.target) {
          result.current.push(record.id);
          continue;
        }
        try {
          await this.moveToImage(record, result.target);
        } catch (error) {
          await this.applyRoutes().catch(() => undefined);
          if (single !== null) throw error;
          throw new HostError(
            error instanceof HostError ? error.code : 'runtime-failed',
            `${errorMessage(error)}. Stopped there; moved: ${names(result.moved.map((m) => m.id))}; ` +
              `skipped: ${names(result.skipped.map((s) => s.id))}; failed: ${record.id}`,
          );
        }
        // The unit was down and may have been served as unavailable meanwhile; routes follow state.
        await this.applyRoutes().catch(() => undefined);
        result.moved.push({ id: record.id, from: record.imageId });
      }
      return result;
    });
  }

  private async moveToImage(record: IAccountRecord, imageId: string): Promise<void> {
    await this.requireGuard(record);
    const secrets = await this.deps.secrets.resolve(record);
    this.track(secrets.modelApiKey);
    const previous = unitSpecOf(record, this.deps.config, this.deps.store.installId);
    const next = { ...previous, image: imageId };
    try {
      await this.deps.runtime.stop(record.id).catch((error: unknown) => {
        if (error instanceof RuntimePortError && error.code === 'unknown-account') return;
        throw error;
      });
      await this.deps.runtime.provision(next);
      await this.deps.runtime.start(next, secrets);
      await this.deps.store.put({ ...record, imageId, updatedAt: this.timestamp() });
      await this.releaseIfUnused(record.imageId);
    } catch (error) {
      const reason = errorMessage(error);
      // The image that failed was retained when its start was tried; nothing is recorded on it.
      await this.releaseIfUnused(imageId);
      try {
        await this.deps.runtime.stop(record.id).catch(() => undefined);
        await this.deps.runtime.provision(previous);
        await this.deps.runtime.start(previous, secrets);
      } catch (rollback) {
        throw new HostError(
          'runtime-failed',
          `Upgrading ${record.id} failed (${reason}) and the previous image could not be started ` +
            `again (${errorMessage(rollback)}); the account is recorded on the previous image and ` +
            'the reconcile loop keeps retrying it',
        );
      }
      throw new HostError(
        'runtime-failed',
        `Upgrading ${record.id} failed (${reason}); the previous image is running again`,
      );
    }
  }

  async delete(id: string, confirmation: string, actor = DEFAULT_ACTOR): Promise<void> {
    return this.command('delete', id, actor, async () => {
      const record = this.require(id);
      this.requireNoProviderOperation(id);
      if (confirmation !== record.id) {
        throw new HostError(
          'confirmation-required',
          `Deleting ${record.id} wipes its state; repeat the account id as the confirmation`,
        );
      }
      await this.deps.store.put({ ...record, state: 'deleting', updatedAt: this.timestamp() });
      await this.applyRoutes();
      await this.removeEverything(record);
    });
  }

  private archiveLimits(): { maxBytes: number } {
    return { maxBytes: this.deps.config.backupMaxBytes };
  }

  /** Copies a runtime's state archive to a file as it is, refusing one past the backup limit. */
  private async copyOut(archive: AsyncIterable<Uint8Array>, path: string): Promise<void> {
    const { maxBytes } = this.archiveLimits();
    let size = 0;
    await pipeline(
      archive,
      async function* (source: AsyncIterable<Uint8Array>) {
        for await (const chunk of source) {
          size += chunk.length;
          if (size > maxBytes) {
            throw new HostError(
              'refused',
              `The state is larger than the backup limit of ${maxBytes} bytes; raise PERSONAL_AGENT_HOST_BACKUP_MAX_BYTES`,
            );
          }
          yield chunk;
        }
      },
      createWriteStream(path, { flags: 'wx', mode: 0o600 }),
    );
  }

  private async stopUnit(id: string): Promise<void> {
    await this.deps.runtime.stop(id).catch((error: unknown) => {
      if (error instanceof RuntimePortError && error.code === 'unknown-account') return;
      throw error;
    });
  }

  /**
   * How a provider change stops a unit. The unit must first prove, under a renewed lease, that no
   * admitted work is in flight; a unit that is busy, refuses, or does not answer is not touched.
   * `committed` then records the point of no return (the caller's durable mark). The unit stops
   * itself, and the container is then removed, which stops it by the engine only if it is still
   * running after its grace period. A unit that was not touched is reopened. One that could not
   * finish its stop has closed its listeners and ends, so it is waited for and removed like one that
   * stopped, and only then is the failure thrown: whoever puts the previous unit back finds none.
   */
  private async drainAndStop(
    record: IAccountRecord,
    operationId: string,
    actor: string,
    committed: () => Promise<void>,
  ): Promise<void> {
    const drained = await this.maintenance.drain(record.id, operationId);
    if (drained.state === 'busy') throw new HostError('unit-busy', UNIT_BUSY_MESSAGE);
    const { generation } = drained;
    let ended: 'stopped' | 'failed' = 'stopped';
    try {
      await committed();
      if (generation !== undefined) {
        ended = await this.maintenance.stop(record.id, generation, operationId, (failedAt) =>
          this.deps.audit
            .append({
              actor,
              command: 'unit-stop',
              account: record.id,
              result: 'failed',
              reason: failedAt === undefined ? 'Stop failed' : `Stop failed at ${failedAt}`,
            })
            .catch((error: unknown) => this.noteAuditFailure(error)),
        );
      }
    } catch (error) {
      await this.maintenance.resume(record.id, operationId, generation);
      throw error;
    }
    await this.stopUnit(record.id);
    if (ended === 'failed') throw new HostError('runtime-failed', STOP_FAILED_MESSAGE);
  }

  /**
   * Runs `work` with the account's unit stopped, then starts it again from the recorded image if it
   * was meant to run (guard first, health checked). A suspended account stays suspended. If the
   * unit cannot be started again and `putBack` is given (the work replaced state), the previous
   * state is put back and the unit started once more; either way the account stays recorded active,
   * so the reconcile loop keeps trying, and the failure says what was left.
   */
  private async whileStopped<T>(
    record: IAccountRecord,
    work: () => Promise<T>,
    putBack?: () => Promise<void>,
  ): Promise<T> {
    const wasActive = record.state === 'active';
    const spec = unitSpecOf(record, this.deps.config, this.deps.store.installId);
    let secrets: Awaited<ReturnType<SecretStore['resolve']>> | undefined;
    if (wasActive) {
      await this.requireGuard(record);
      secrets = await this.deps.secrets.resolve(record);
      this.track(secrets.modelApiKey);
      await this.stopUnit(record.id);
    }
    let result: T | undefined;
    let failure: unknown;
    try {
      result = await work();
    } catch (error) {
      failure = error;
    }
    if (wasActive) {
      const start = async (): Promise<void> => {
        await this.deps.runtime.provision(spec);
        await this.deps.runtime.start(spec, secrets ?? {});
      };
      try {
        await start();
      } catch (error) {
        const note = await this.recoverStart(record.id, error, failure, start, putBack);
        await this.applyRoutes().catch(() => undefined);
        throw new HostError('runtime-failed', note);
      }
    }
    await this.applyRoutes().catch(() => undefined);
    if (failure !== undefined) throw failure;
    return result as T;
  }

  private async recoverStart(
    id: string,
    startError: unknown,
    failure: unknown,
    start: () => Promise<void>,
    putBack: (() => Promise<void>) | undefined,
  ): Promise<string> {
    const first = `The unit of ${id} could not be started again (${errorMessage(startError)})`;
    if (failure !== undefined) {
      return `${first}; the operation itself failed first: ${errorMessage(failure)}. The account stays active and the reconcile loop keeps trying`;
    }
    if (putBack === undefined) {
      return `${first}; the account stays active and the reconcile loop keeps trying`;
    }
    try {
      await this.stopUnit(id);
      await putBack();
    } catch (error) {
      return `${first}, and the previous state could not be put back (${errorMessage(error)}); the account stays active and its state is incomplete, so restore a backup again`;
    }
    try {
      await start();
    } catch (error) {
      return `${first}; the previous state is back but the unit does not start from it either (${errorMessage(error)}); the account stays active and the reconcile loop keeps trying`;
    }
    return `${first}; the previous state is back and the unit is running again`;
  }

  /**
   * Takes a consistent copy of an account's state: the unit is stopped, its state read and checked
   * into a private file, the unit started again, and only then is the archive handed over. If the
   * unit cannot be started again the command fails and no archive is handed over.
   */
  async backup(id: string, actor = DEFAULT_ACTOR): Promise<IBackupHandle> {
    return this.command('backup', id, actor, async () => {
      const record = this.require(id);
      this.requireNoProviderOperation(id);
      if (record.state === 'provisioning' || record.state === 'deleting') {
        throw new HostError('busy', `Account ${id} is ${record.state}`);
      }
      const spec = unitSpecOf(record, this.deps.config, this.deps.store.installId);
      const file = this.deps.spool.file('backup');
      try {
        const stored = await this.whileStopped(record, async () => {
          try {
            return await storeState(
              await this.deps.runtime.exportState(spec),
              file.path,
              this.archiveLimits(),
            );
          } catch (error) {
            if (error instanceof ArchiveError) throw new HostError('refused', error.message);
            throw error;
          }
        });
        const release = record.release?.current;
        const fields = {
          ...(release && {
            workload: {
              ...(release.contract === 'basic-v1' && {
                instanceProof: await this.deps.secrets.archiveProof(record, stored.contentSha256),
              }),
              lineage: release.id.split('@')[0],
              stateSchema: release.stateSchema,
              contract: release.contract,
            },
          }),
          account: record.id,
          hostname: record.hostname,
          imageId: record.imageId,
          createdAt: this.timestamp(),
        };
        const handle: IBackupHandle = {
          manifest: {
            format: release ? 2 : 1,
            ...fields,
            contentSha256: stored.contentSha256,
            entries: stored.entries,
            bytes: stored.bytes,
          },
          size: archiveSize(stored, fields),
          stream: () => archiveStream(file.path, stored, fields),
          release: () => file.remove(),
        };
        return handle;
      } catch (error) {
        await file.remove();
        throw error;
      }
    });
  }

  /** Receives an upload into a private file, refusing one past the backup limit. Not a command. */
  async stageUpload(source: AsyncIterable<Uint8Array>): Promise<ISpoolFile> {
    const file = this.deps.spool.file('upload');
    const { maxBytes } = this.archiveLimits();
    let size = 0;
    try {
      await pipeline(
        source,
        async function* (chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) {
            size += chunk.length;
            if (size > maxBytes) {
              throw new HostError(
                'invalid-input',
                `The archive is larger than the limit of ${maxBytes} bytes`,
              );
            }
            yield chunk;
          }
        },
        createWriteStream(file.path, { flags: 'wx', mode: 0o600 }),
      );
      return file;
    } catch (error) {
      await file.remove();
      throw error;
    }
  }

  /**
   * Replaces an account's state with a backup. The archive is checked in full first; then the unit
   * is stopped, today's state copied aside, the backup put in place and the unit started again. A
   * failure at any step puts the previous state back, so the account is never left half-restored.
   * The stored key is kept: a backup never holds one.
   */
  async restore(
    id: string,
    upload: ISpoolFile,
    options: { fromOtherAccount: boolean },
    actor = DEFAULT_ACTOR,
  ): Promise<IRestoreResult> {
    return this.command('restore', id, actor, async () => {
      const record = this.require(id);
      this.requireNoProviderOperation(id);
      if (record.state === 'provisioning' || record.state === 'deleting') {
        throw new HostError('busy', `Account ${id} is ${record.state}`);
      }
      let manifest: IBackupManifest;
      try {
        manifest = await verifyArchive(upload.path, this.archiveLimits());
      } catch (error) {
        if (error instanceof ArchiveError) {
          throw new HostError('invalid-input', `The archive is refused: ${error.message}`);
        }
        throw error;
      }
      const release = record.release?.current;
      if (
        manifest.workload
          ? !release ||
            manifest.workload.lineage !== release.id.split('@')[0] ||
            manifest.workload.contract !== release.contract ||
            manifest.workload.stateSchema !== release.stateSchema
          : release !== undefined &&
            (release.contract !== 'personal-v1' || release.stateSchema !== 'personal-v1')
      ) {
        throw new HostError(
          'refused',
          'The backup does not match the target workload and state schema',
        );
      }
      if (
        release?.contract === 'basic-v1' &&
        (manifest.account !== record.id ||
          manifest.workload?.instanceProof !==
            (await this.deps.secrets.archiveProof(record, manifest.contentSha256)))
      )
        throw new HostError(
          'refused',
          'Basic agent credentials and history can only be restored to their original instance',
        );
      if (manifest.account !== record.id && !options.fromOtherAccount) {
        throw new HostError(
          'refused',
          `This backup is of account ${manifest.account}, not ${record.id}; ` +
            "restoring another account's state needs --from-other-account",
        );
      }
      const spec = unitSpecOf(record, this.deps.config, this.deps.store.installId);
      const previous = this.deps.spool.file('previous');
      const putBack = async (): Promise<void> => {
        await this.deps.runtime.importState(spec, createReadStream(previous.path));
      };
      try {
        await this.whileStopped(
          record,
          async () => {
            await this.deps.runtime.provision(spec);
            await this.copyOut(await this.deps.runtime.exportState(spec), previous.path);
            try {
              await this.deps.runtime.importState(spec, stateEntries(upload.path));
            } catch (error) {
              const outcome = await putBack().then(
                () => 'the previous state is back in place',
                (back: unknown) =>
                  `the previous state could not be put back either (${errorMessage(back)}); the account's state is incomplete, so restore a backup again`,
              );
              throw new HostError(
                'runtime-failed',
                `Restoring ${id} failed (${errorMessage(error)}); ${outcome}`,
              );
            }
          },
          putBack,
        );
      } finally {
        await previous.remove();
      }
      return { account: record.id, from: manifest, restarted: record.state === 'active' };
    });
  }

  async accessCode(id: string, actor = DEFAULT_ACTOR): Promise<string> {
    return this.command('access-code', id, actor, async () => {
      const record = this.require(id);
      if (record.release?.current.contract === 'basic-v1')
        throw new HostError('refused', 'Basic agents use scoped session tokens');
      if (record.state === 'provisioning' || record.state === 'deleting') {
        throw new HostError('busy', `Account ${id} is ${record.state}`);
      }
      const spec = unitSpecOf(record, this.deps.config, this.deps.store.installId);
      return (await this.deps.runtime.accessCode(spec)).code;
    });
  }

  async list(actor = DEFAULT_ACTOR): Promise<IAccountView[]> {
    return this.command('list', null, actor, async () => {
      const units = new Map((await this.deps.runtime.list()).map((u) => [u.account, u]));
      return Promise.all(this.deps.store.list().map((r) => this.view(r, units.get(r.id))));
    });
  }

  async show(id: string, actor = DEFAULT_ACTOR): Promise<IAccountView> {
    return this.command('show', id, actor, async () => this.view(this.require(id)));
  }

  async status(actor = DEFAULT_ACTOR): Promise<IStatusReport> {
    return this.command('status', null, actor, async () => {
      const description = await this.deps.runtime.describe({ repair: false });
      const units = new Map((await this.deps.runtime.list()).map((u) => [u.account, u]));
      const records = this.deps.store.list();
      const recorded = new Set(records.map((r) => r.id));
      return {
        runtime: {
          backend: description.backend,
          isolation: description.isolation,
          guard: description.guard.state,
        },
        routesHash: this.routesHash,
        baseDomain: this.deps.config.baseDomain,
        domainMismatches: records
          .filter((r) => r.hostname !== hostnameFor(r.id, this.deps.config.baseDomain))
          .map((r) => ({ id: r.id, hostname: r.hostname })),
        audit: { failures: this.auditFailures, last: this.lastAuditFailure },
        accounts: records.map((r) => {
          const unit = units.get(r.id);
          const loop = this.reconciler.accountStatus(r.id);
          return {
            id: r.id,
            desired: r.state,
            actual: unit ? unit.state : 'absent',
            healthy: unit?.healthy === true && unit.providerRevision === r.providerRevision,
            imageId: r.imageId,
            lastRestartAt: loop.lastRestartAt === null ? null : isoOf(loop.lastRestartAt),
            backoff:
              loop.backoff === null
                ? null
                : { failures: loop.backoff.failures, retryAt: isoOf(loop.backoff.retryAt) },
          };
        }),
        orphans: [...units.keys()].filter((account) => !recorded.has(account)).sort(),
      };
    });
  }

  /**
   * Whether the host is fit to serve, as one answer a monitor can act on: the guard is verified,
   * the routes are current, and every active account's unit is running, healthy and on the image it
   * is recorded to run. It reads live state and repairs nothing, not even the guard: it only
   * verifies it, so a guard that went missing is reported until the reconcile loop reapplies it.
   */
  async health(actor = DEFAULT_ACTOR): Promise<IHealthReport> {
    return this.command('health', null, actor, async () => {
      const problems: IHealthProblem[] = [];
      try {
        const { guard } = await this.deps.runtime.describe({ repair: false });
        if (guard.state !== 'verified') {
          problems.push({
            kind: 'guard',
            account: null,
            message: `the network guard is not verified${guard.detail ? ` (${guard.detail})` : ''}`,
          });
        }
      } catch (error) {
        problems.push({
          kind: 'guard',
          account: null,
          message: `the network guard cannot be checked (${errorMessage(error)})`,
        });
      }
      if (this.routesHash === null || this.routesFailed || this.routesWithheld) {
        problems.push({
          kind: 'routes',
          account: null,
          message: this.routesWithheld
            ? 'the proxy routes withhold every account until a reconcile pass finds the guard verified'
            : this.routesFailed
              ? 'the proxy routes are not current: the last apply failed'
              : 'the proxy routes have not been applied yet',
        });
      }
      const active = this.deps.store.list().filter((r) => r.state === 'active');
      let units: Map<string, IUnitStatus> | undefined;
      try {
        units = new Map((await this.deps.runtime.list()).map((u) => [u.account, u]));
      } catch (error) {
        problems.push({
          kind: 'runtime',
          account: null,
          message: `the units cannot be listed (${errorMessage(error)})`,
        });
      }
      for (const record of units ? active : []) {
        const unit = units?.get(record.id);
        if (unit?.state !== 'running') {
          problems.push({
            kind: 'unit-down',
            account: record.id,
            message: `the unit is ${unit ? unit.state : 'absent'} but the account is active`,
          });
        } else if (!unit.healthy) {
          problems.push({
            kind: 'unit-unhealthy',
            account: record.id,
            message: 'the unit is running but not healthy',
          });
        } else if (unit.imageId !== undefined && unit.imageId !== record.imageId) {
          problems.push({
            kind: 'unit-image',
            account: record.id,
            message: `the unit runs image ${shortId(unit.imageId)}, not the recorded ${shortId(record.imageId)}`,
          });
        } else if (unit.releaseRevision !== runtimeReleaseRevision(record) || record.releaseDrain) {
          problems.push({
            kind: 'unit-image',
            account: record.id,
            message: 'the release is transitioning or does not match the recorded revision',
          });
        } else if (unit.providerRevision !== record.providerRevision) {
          problems.push({
            kind: 'unit-provider',
            account: record.id,
            message: 'the unit provider revision does not match the recorded revision',
          });
        }
      }
      return { healthy: problems.length === 0, checked: active.length, problems };
    });
  }

  /** One reconcile pass: re-verify the guard, restart what should run, report strays. */
  async reconcile(): Promise<IReconcileReport> {
    return this.exclusive(async () => {
      const failed = await this.recoverReleaseDrains();
      await this.failClosedOnError(async () => {
        if (await this.recoverProviderOperations()) await this.pruneProviderKeys('reconcile');
      });
      const report = await this.reconciler.pass();
      report.failed.push(...failed);
      return report;
    });
  }

  private async view(record: IAccountRecord, unit?: IUnitStatus): Promise<IAccountView> {
    let runtime: IAccountView['runtime'] = unit ? shown(unit) : { state: 'unknown' };
    if (!unit) {
      try {
        runtime = shown(await this.deps.runtime.inspect(record.id));
      } catch {
        runtime = { state: 'unknown' };
      }
    }
    const hasKey =
      record.keySource === 'account'
        ? await this.deps.secrets.hasAccountKey(record.id, record.providerRevision)
        : record.keySource === 'operator' && (await this.deps.secrets.hasOperatorKey());
    return {
      id: record.id,
      ...(record.release && {
        release: {
          id: record.release.current.id,
          revision: record.release.revision,
          contract: record.release.current.contract,
          ...(record.release.previous && { previous: record.release.previous.id }),
        },
      }),
      ...(record.projectId && {
        projectId: record.projectId,
        projectBinding: record.projectBinding,
      }),
      hostname: record.hostname,
      url: publicOrigin(this.deps.config, record.hostname),
      backend: record.backend,
      state: record.state,
      provider: record.provider,
      providerRevision: record.providerRevision ?? null,
      keySource: record.keySource,
      key: hasKey ? 'set' : 'unset',
      limits: record.limits,
      imageId: record.imageId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      runtime,
    };
  }
}
