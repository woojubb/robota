import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { HostError } from '../errors.js';
import {
  assertOwnerOnly,
  ensurePrivateDir,
  isNotFound,
  syncDirectory,
  writeFileAtomic,
} from '../fs-util.js';
import {
  CREATION_LIMITS,
  CREATION_PROJECT_ID,
  creationAccountId,
  creationBinding,
  isTerminalCreationStatus,
  parseCreationLedger,
  parseCreationOperation,
  parseCreationSlot,
  validateCreationTransition,
  type ICreationLedger,
  type ICreationOperation,
} from './creation-operation.js';
import {
  canAdvanceProviderOperation,
  type IProviderOperation,
  isTerminalProviderOperationStatus,
  parseProviderOperation,
} from './provider-operation.js';
import { type IAccountRecord, PROVIDER_REVISION } from './types.js';
import { parseAccountRecord } from './validate.js';

const LEGACY_STORE_VERSION = 2;
const REVISION_STORE_VERSION = 3;
const OPERATION_STORE_VERSION = 4;
const RELEASE_STORE_VERSION = 5;
const CREATION_STORE_VERSION = 6;
const INSTALL_ID = /^[a-f0-9]{8}$/u;

interface IStoreState {
  /** Generated once; prefixes every object the engine holds for this install. */
  installId: string;
  accounts: IAccountRecord[];
  /** Keeps account creation times distinct after deletion, even when the clock goes backward. */
  latestDeletedAccountCreatedAt?: number;
}

type TStoreFile = IStoreState &
  (
    | { version: typeof LEGACY_STORE_VERSION | typeof REVISION_STORE_VERSION }
    | {
        version: typeof OPERATION_STORE_VERSION | typeof RELEASE_STORE_VERSION;
        providerOperations: IProviderOperation[];
      }
    | ({
        version: typeof CREATION_STORE_VERSION;
        providerOperations: IProviderOperation[];
      } & ICreationLedger)
  );

function operationKey(operation: Pick<IProviderOperation, 'accountId' | 'operationId'>): string {
  return `${operation.accountId}/${operation.operationId}`;
}

function parseStore(text: string, path: string): TStoreFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new HostError('store-corrupt', `${path} is not valid JSON; refusing to use it`);
  }
  if (typeof raw !== 'object' || raw === null) {
    throw new HostError('store-corrupt', `${path} must hold an object`);
  }
  const file = raw as Record<string, unknown>;
  const { version } = file;
  if (
    version !== LEGACY_STORE_VERSION &&
    version !== REVISION_STORE_VERSION &&
    version !== OPERATION_STORE_VERSION &&
    version !== RELEASE_STORE_VERSION &&
    version !== CREATION_STORE_VERSION
  ) {
    throw new HostError('store-corrupt', `${path} has an unsupported version`);
  }
  if (typeof file.installId !== 'string' || !INSTALL_ID.test(file.installId)) {
    throw new HostError('store-corrupt', `${path} has an invalid install id`);
  }
  if (
    version < CREATION_STORE_VERSION &&
    ['protectedCreationProjects', 'creationOperations', 'creationSlots'].some(
      (field) => field in file,
    )
  )
    throw new HostError('store-corrupt', 'Creation entries recorded before their store version');
  const latestDeletedAccountCreatedAt = file.latestDeletedAccountCreatedAt;
  if (
    latestDeletedAccountCreatedAt !== undefined &&
    (typeof latestDeletedAccountCreatedAt !== 'number' ||
      !Number.isSafeInteger(latestDeletedAccountCreatedAt) ||
      Math.abs(latestDeletedAccountCreatedAt) >= 8_640_000_000_000_000)
  ) {
    throw new HostError('store-corrupt', `${path} has an invalid deleted account timestamp`);
  }
  if (!Array.isArray(file.accounts)) {
    throw new HostError('store-corrupt', `${path} must hold an accounts list`);
  }
  const accounts = file.accounts.map((entry: unknown, index) => {
    const where = `${path} accounts[${index}]`;
    const account = parseAccountRecord(entry, where);
    if (account.release !== undefined && version < RELEASE_STORE_VERSION)
      throw new HostError('store-corrupt', 'Release recorded before its store version');
    if (typeof entry !== 'object' || entry === null || !('providerRevision' in entry)) {
      return account;
    }
    const { providerRevision } = entry;
    if (
      version === LEGACY_STORE_VERSION ||
      typeof providerRevision !== 'string' ||
      !PROVIDER_REVISION.test(providerRevision)
    ) {
      throw new HostError('store-corrupt', `${where} has an invalid provider revision`);
    }
    return { ...account, providerRevision };
  });
  const seen = new Set<string>();
  const slots = new Set<number>();
  for (const account of accounts) {
    for (const key of [account.id, account.hostname]) {
      if (seen.has(key)) throw new HostError('store-corrupt', `${path} repeats ${key}`);
      seen.add(key);
    }
    if (slots.has(account.subnetSlot)) {
      throw new HostError('store-corrupt', `${path} repeats subnet slot ${account.subnetSlot}`);
    }
    slots.add(account.subnetSlot);
  }
  const state: IStoreState = {
    installId: file.installId,
    accounts,
    ...(latestDeletedAccountCreatedAt !== undefined && { latestDeletedAccountCreatedAt }),
  };
  if (version === LEGACY_STORE_VERSION || version === REVISION_STORE_VERSION) {
    if ('providerOperations' in file) {
      throw new HostError(
        'store-corrupt',
        `${path} has provider operations before their store version`,
      );
    }
    return { ...state, version };
  }
  if (!Array.isArray(file.providerOperations)) {
    throw new HostError('store-corrupt', `${path} must hold a provider operations list`);
  }
  const operationKeys = new Set<string>();
  const providerOperations = file.providerOperations.map((entry: unknown, index) => {
    const operation = parseProviderOperation(entry, `${path} providerOperations[${index}]`);
    const key = operationKey(operation);
    if (operationKeys.has(key)) {
      throw new HostError('store-corrupt', `${path} repeats a provider operation`);
    }
    operationKeys.add(key);
    return operation;
  });
  if (version === CREATION_STORE_VERSION) {
    const ledger = parseCreationLedger(file);
    const byId = new Map(accounts.map((record) => [record.id, record]));
    const byEpoch = new Map(
      ledger.creationOperations.map((op) => [`${creationBinding(op)}/${op.slotGeneration}`, op]),
    );
    for (const slot of ledger.creationSlots) {
      const op = byEpoch.get(`${slot.binding}/${slot.generation}`);
      const record = byId.get(creationAccountId(slot.binding));
      if (op?.status === 'executing' || op?.status === 'recovery_required') {
        if (!matchesProvisioningAccount(op, record))
          throw new HostError('store-corrupt', 'Creation operation lost its provisioning record');
      } else if (
        record &&
        (op?.status !== 'committed' ||
          record.createdAt !== op.accountCreatedAt ||
          record.state === 'provisioning' ||
          record.projectId !== slot.projectId ||
          record.projectBinding !== slot.binding)
      ) {
        throw new HostError('store-corrupt', 'Creation slot has an unexpected account');
      }
    }
    return { ...state, version, providerOperations, ...ledger };
  }
  return { ...state, version, providerOperations };
}

function withAccount(
  accounts: readonly IAccountRecord[],
  record: IAccountRecord,
): IAccountRecord[] {
  const next = accounts.filter((account) => account.id !== record.id);
  next.push(record);
  next.sort((left, right) => left.id.localeCompare(right.id));
  return next;
}

function matchesProvisioningAccount(
  op: ICreationOperation,
  record: IAccountRecord | undefined,
): boolean {
  const binding = creationBinding(op);
  return (
    !!record &&
    record.state === 'provisioning' &&
    record.id === creationAccountId(binding) &&
    record.projectId === op.projectId &&
    record.projectBinding === binding &&
    record.createdAt === op.accountCreatedAt &&
    record.release?.current.contract === 'basic-v1' &&
    record.release.current.id === op.release &&
    record.release.revision === op.releaseRevision &&
    record.keySource === 'account'
  );
}

/** Account records in one owner-only file, written atomically and checked on every load. */
export class AccountStore {
  private writes: Promise<void> = Promise.resolve();

  private constructor(
    private readonly path: string,
    private snapshot: TStoreFile,
  ) {}

  private uncertain = false;

  private get file(): TStoreFile {
    if (this.uncertain)
      throw new HostError(
        'store-corrupt',
        'The last durable write was uncertain; reopen the store to recover',
      );
    return this.snapshot;
  }

  static async open(stateDir: string): Promise<AccountStore> {
    await ensurePrivateDir(stateDir);
    const path = join(stateDir, 'accounts.json');
    try {
      await assertOwnerOnly(path, 'Account store');
      const file = parseStore(await readFile(path, 'utf8'), path);
      if (file.version === CREATION_STORE_VERSION) await syncDirectory(stateDir, true);
      return new AccountStore(path, file);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    const store = new AccountStore(path, {
      version: LEGACY_STORE_VERSION,
      installId: randomBytes(4).toString('hex'),
      accounts: [],
    });
    await store.persist(store.file);
    return store;
  }

  get installId(): string {
    return this.file.installId;
  }

  get minimumAccountCreationTime(): number {
    return (this.file.latestDeletedAccountCreatedAt ?? Number.NEGATIVE_INFINITY) + 1;
  }

  list(): IAccountRecord[] {
    return this.file.accounts.map((a) => structuredClone(a));
  }

  get(id: string): IAccountRecord | undefined {
    const found = this.file.accounts.find((a) => a.id === id);
    return found ? structuredClone(found) : undefined;
  }

  /** Older hosts must refuse the store before a candidate with a revision can run. */
  enableProviderRevisions(): Promise<void> {
    return this.write(async () => {
      if (this.file.version === LEGACY_STORE_VERSION) {
        await this.persist({ ...this.file, version: REVISION_STORE_VERSION });
      }
    });
  }

  /** Inserts or replaces a record. The in-memory view changes only after the file is on disk. */
  put(record: IAccountRecord): Promise<void> {
    const input = structuredClone(record);
    return this.write(async () => {
      const current = this.get(input.id);
      if (
        this.pendingCreationFor(input.id) ||
        (!current &&
          (this.isCreationAccountProtected(input.id) ||
            (input.projectId
              ? this.isCreationProjectProtected(input.projectId)
              : this.hasProtectedCreationProjects() && /^p-[0-9a-f]{28}$/u.test(input.id))))
      )
        throw new HostError('conflict', 'This account requires a project creation operation');
      if (
        current &&
        this.isCreationAccountProtected(input.id) &&
        (current.createdAt !== input.createdAt ||
          current.projectId !== input.projectId ||
          current.projectBinding !== input.projectBinding ||
          input.state === 'provisioning')
      )
        throw new HostError('conflict', 'Cannot replace the identity of a committed creation');
      const accounts = withAccount(this.file.accounts, input);
      if (input.release && this.file.version < RELEASE_STORE_VERSION) {
        await this.persist({
          ...this.file,
          version: RELEASE_STORE_VERSION,
          providerOperations: this.providerOperations,
          accounts,
        });
      } else if (
        this.file.version === LEGACY_STORE_VERSION &&
        input.providerRevision !== undefined
      ) {
        await this.persist({ ...this.file, version: REVISION_STORE_VERSION, accounts });
      } else {
        await this.persist({ ...this.file, accounts });
      }
    });
  }

  remove(id: string): Promise<void> {
    return this.write(async () => {
      if (this.pendingCreationFor(id))
        throw new HostError('conflict', 'This account has a pending creation operation');
      const removed = this.get(id);
      if (removed === undefined) return;
      const createdAt = Date.parse(removed.createdAt);
      if (!Number.isFinite(createdAt))
        throw new HostError('store-corrupt', 'The deleted account has an invalid creation time');
      await this.persist({
        ...this.file,
        accounts: this.file.accounts.filter((account) => account.id !== id),
        latestDeletedAccountCreatedAt: Math.max(
          createdAt,
          this.file.latestDeletedAccountCreatedAt ?? Number.NEGATIVE_INFINITY,
        ),
      });
    });
  }

  private get creationState(): ICreationLedger {
    const file = this.file;
    return file.version === CREATION_STORE_VERSION
      ? file
      : { protectedCreationProjects: [], creationSlots: [], creationOperations: [] };
  }

  private pendingCreationFor(accountId: string): boolean {
    return this.creationState.creationOperations.some(
      (op) =>
        !isTerminalCreationStatus(op.status) &&
        creationAccountId(creationBinding(op)) === accountId,
    );
  }

  private creationSnapshot(): Extract<TStoreFile, { version: typeof CREATION_STORE_VERSION }> {
    return {
      ...this.file,
      version: CREATION_STORE_VERSION,
      providerOperations: this.providerOperations,
      ...this.creationState,
    };
  }

  hasProtectedCreationProjects(): boolean {
    return this.creationState.protectedCreationProjects.length > 0;
  }

  isCreationProjectProtected(projectId: string): boolean {
    return this.creationState.protectedCreationProjects.includes(projectId);
  }

  protectCreationProjects(projectIds: readonly string[]): Promise<void> {
    const ids = [...projectIds];
    return this.write(async () => {
      if (ids.some((id) => !CREATION_PROJECT_ID.test(id)))
        throw new HostError('invalid-input', 'Invalid creation project');
      const snapshot = this.creationSnapshot();
      const projects = new Set([...snapshot.protectedCreationProjects, ...ids]);
      if (projects.size === snapshot.protectedCreationProjects.length) return;
      if (projects.size > CREATION_LIMITS.projects)
        throw new HostError('refused', 'Protected project capacity reached');
      await this.persist({ ...snapshot, protectedCreationProjects: [...projects] });
    });
  }

  isCreationSlotProtected(binding: string): boolean {
    return this.creationState.creationSlots.some((slot) => slot.binding === binding);
  }

  isCreationAccountProtected(accountId: string): boolean {
    return this.creationState.creationSlots.some(
      (slot) => creationAccountId(slot.binding) === accountId,
    );
  }

  getCreationSlotGeneration(projectId: string, binding: string): number {
    const slot = this.creationState.creationSlots.find((entry) => entry.binding === binding);
    if (slot && slot.projectId !== projectId)
      throw new HostError('conflict', 'Invalid creation slot binding');
    return slot?.generation ?? 1;
  }

  private withProtectedSlot(projectId: string, binding: string, expectedGeneration: number) {
    if (this.getCreationSlotGeneration(projectId, binding) !== expectedGeneration)
      throw new HostError('conflict', 'The creation slot generation changed');
    const slot = parseCreationSlot({ projectId, binding, generation: expectedGeneration });
    const file = this.creationSnapshot();
    if (file.creationSlots.some((entry) => entry.binding === binding)) return file;
    if (
      file.creationSlots.length >= CREATION_LIMITS.slots ||
      file.creationSlots.filter((s) => s.projectId === projectId).length >=
        CREATION_LIMITS.perProject ||
      (!this.isCreationProjectProtected(projectId) &&
        file.protectedCreationProjects.length >= CREATION_LIMITS.projects)
    )
      throw new HostError('refused', 'Protected creation slot capacity reached');
    if (this.isCreationAccountProtected(creationAccountId(binding)))
      throw new HostError('conflict', 'Creation slot identifier unavailable');
    return {
      ...file,
      protectedCreationProjects: [...new Set([...file.protectedCreationProjects, projectId])],
      creationSlots: [...file.creationSlots, slot],
    };
  }

  advanceCreationSlot(
    projectId: string,
    binding: string,
    expectedGeneration: number,
  ): Promise<number> {
    return this.write(async () => {
      const file = this.withProtectedSlot(projectId, binding, expectedGeneration);
      if (
        this.get(creationAccountId(binding)) ||
        file.creationOperations.some(
          (op) => creationBinding(op) === binding && !isTerminalCreationStatus(op.status),
        )
      )
        throw new HostError('conflict', 'Creation slot is occupied');
      if (expectedGeneration >= Number.MAX_SAFE_INTEGER)
        throw new HostError('refused', 'Creation slot generation exhausted');
      const advanced = expectedGeneration + 1;
      const creationSlots = file.creationSlots.map((s) =>
        s.binding === binding ? { ...s, generation: advanced } : s,
      );
      await this.persist({ ...file, creationSlots });
      return advanced;
    });
  }

  listCreationOperations(): ICreationOperation[] {
    return structuredClone(this.creationState.creationOperations);
  }

  getCreationOperation(projectId: string, operationId: string): ICreationOperation | undefined {
    const op = this.creationState.creationOperations.find(
      (entry) => entry.projectId === projectId && entry.operationId === operationId,
    );
    return op && structuredClone(op);
  }

  /** First dispatch and final commitment each bind the operation and its owned account in one durable write. */
  putCreationOperation(operation: ICreationOperation, account?: IAccountRecord): Promise<void> {
    const input = structuredClone(operation);
    const accountInput = account && structuredClone(account);
    return this.write(async () => {
      const next = parseCreationOperation(input);
      const previous = this.getCreationOperation(next.projectId, next.operationId);
      validateCreationTransition(next, previous);
      const binding = creationBinding(next);
      if (isDeepStrictEqual(previous, next)) {
        if (!accountInput || isDeepStrictEqual(accountInput, this.get(creationAccountId(binding))))
          return;
        throw new HostError('conflict', 'A repeated creation operation cannot change its account');
      }
      const file = this.withProtectedSlot(next.projectId, binding, next.slotGeneration);
      const accountId = creationAccountId(binding);
      const current = this.get(accountId);
      const owned = matchesProvisioningAccount(next, current);
      if (!previous) {
        if (
          file.creationOperations.length >= CREATION_LIMITS.operations ||
          file.creationOperations.filter((o) => o.projectId === next.projectId).length >=
            CREATION_LIMITS.perProject
        )
          throw new HostError('refused', 'Creation operation history capacity reached');
        if (
          current ||
          file.creationOperations.some(
            (o) => o.slotGeneration === next.slotGeneration && creationBinding(o) === binding,
          )
        )
          throw new HostError('conflict', 'Creation slot has already been reserved');
      }
      let accounts = file.accounts;
      let deleted = file.latestDeletedAccountCreatedAt;
      const conflict = (): never => {
        throw new HostError('conflict', 'Creation operation and account update disagree');
      };
      if (next.status === 'executing' && previous?.status === 'prepared') {
        if (
          current ||
          !accountInput ||
          !matchesProvisioningAccount(next, accountInput) ||
          accountInput.providerRevision !== undefined
        )
          return conflict();
        const record = parseAccountRecord(accountInput, 'Creation operation account');
        if (
          accounts.some((a) => a.hostname === record.hostname || a.subnetSlot === record.subnetSlot)
        )
          return conflict();
        accounts = withAccount(accounts, record);
      } else if (next.status === 'committed') {
        if (
          !current ||
          !owned ||
          !accountInput ||
          !isDeepStrictEqual(accountInput, {
            ...current,
            state: 'active',
            updatedAt: accountInput.updatedAt,
          })
        )
          return conflict();
        accounts = withAccount(
          accounts,
          parseAccountRecord(accountInput, 'Committed creation account'),
        );
      } else {
        if (accountInput || (next.accountCreatedAt ? !owned : current !== undefined))
          return conflict();
        if (next.status === 'failed' && current) {
          accounts = accounts.filter((a) => a.id !== accountId);
          deleted = Math.max(deleted ?? Number.NEGATIVE_INFINITY, Date.parse(current.createdAt));
        }
      }
      const creationOperations = file.creationOperations.filter(
        (o) => o.projectId !== next.projectId || o.operationId !== next.operationId,
      );
      creationOperations.push(next);
      await this.persist({
        ...file,
        accounts,
        creationOperations,
        ...(deleted !== undefined && { latestDeletedAccountCreatedAt: deleted }),
      });
    });
  }

  getProviderOperation(accountId: string, operationId: string): IProviderOperation | undefined {
    const match = this.providerOperations.find(
      (operation) => operation.accountId === accountId && operation.operationId === operationId,
    );
    return match === undefined ? undefined : structuredClone(match);
  }

  listProviderOperations(): IProviderOperation[] {
    return structuredClone(this.providerOperations);
  }

  /** Publish the outcome and the account record in the same durable snapshot. */
  putProviderOperation(operation: IProviderOperation, account?: IAccountRecord): Promise<void> {
    const input = structuredClone(operation);
    const accountInput = account === undefined ? undefined : structuredClone(account);
    return this.write(async () => {
      const next = parseProviderOperation(input, 'Provider operation');
      if (this.pendingCreationFor(next.accountId))
        throw new HostError('conflict', 'This account has a pending creation operation');
      const key = operationKey(next);
      const previous = this.providerOperations.find((entry) => operationKey(entry) === key);
      if (previous !== undefined && isTerminalProviderOperationStatus(previous.status)) {
        if (isDeepStrictEqual(previous, next)) return;
        throw new HostError('conflict', 'The provider operation already has a final outcome');
      }
      const record =
        accountInput === undefined
          ? undefined
          : {
              ...parseAccountRecord(accountInput, 'Provider operation account'),
              ...(accountInput.providerRevision !== undefined && {
                providerRevision: accountInput.providerRevision,
              }),
            };
      this.validateProviderOperationUpdate(next, previous, record);
      const providerOperations = this.providerOperations.filter(
        (entry) => operationKey(entry) !== key,
      );
      providerOperations.push(next);
      const base =
        this.file.version === CREATION_STORE_VERSION || this.file.version === RELEASE_STORE_VERSION
          ? this.file
          : ({ ...this.file, version: OPERATION_STORE_VERSION } as const);
      await this.persist({
        ...base,
        accounts:
          record === undefined ? this.file.accounts : withAccount(this.file.accounts, record),
        providerOperations,
      });
    });
  }

  private get providerOperations(): IProviderOperation[] {
    return 'providerOperations' in this.file ? this.file.providerOperations : [];
  }

  private validateProviderOperationUpdate(
    next: IProviderOperation,
    previous: IProviderOperation | undefined,
    record: IAccountRecord | undefined,
  ): void {
    const cancelledBeforePreparation =
      next.status === 'cancelled' &&
      next.changed === false &&
      next.providerRevision === next.expectedRevision &&
      record === undefined;
    if (previous === undefined && next.status !== 'prepared' && !cancelledBeforePreparation) {
      throw new HostError('conflict', 'The provider operation must be prepared first');
    }
    if (
      previous !== undefined &&
      (previous.accountCreatedAt !== next.accountCreatedAt ||
        previous.createdAt !== next.createdAt ||
        previous.expectedRevision !== next.expectedRevision ||
        previous.candidateRevision !== next.candidateRevision ||
        !isDeepStrictEqual(previous.provider, next.provider))
    ) {
      throw new HostError('conflict', 'The provider operation intent cannot change');
    }
    if (previous !== undefined && !canAdvanceProviderOperation(previous.status, next.status)) {
      throw new HostError('conflict', 'The provider operation cannot return to an earlier state');
    }
    const current = this.get(next.accountId);
    if (
      current?.createdAt !== next.accountCreatedAt ||
      (current.providerRevision ?? null) !== next.expectedRevision ||
      current.provider.type !== next.provider.type ||
      current.provider.baseUrl !== next.provider.baseUrl
    ) {
      throw new HostError('conflict', 'The provider operation no longer matches the account');
    }
    if (
      next.status === 'committed' &&
      (next.changed
        ? previous?.status !== 'running'
        : current.provider.model !== next.provider.model)
    ) {
      throw new HostError('conflict', 'The provider operation cannot commit this outcome');
    }
    if (record === undefined) {
      if (next.status === 'committed' && next.changed) {
        throw new HostError(
          'conflict',
          'A changed provider outcome requires the matching account record',
        );
      }
      return;
    }
    if (
      !isTerminalProviderOperationStatus(next.status) ||
      !isDeepStrictEqual(record, {
        ...current,
        provider: next.status === 'committed' ? next.provider : current.provider,
        ...(next.providerRevision !== undefined &&
          next.providerRevision !== null && {
            providerRevision: next.providerRevision,
          }),
        updatedAt: record.updatedAt,
      })
    ) {
      throw new HostError(
        'conflict',
        'The account record does not match the provider operation outcome',
      );
    }
  }

  private write<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.writes.then(operation);
    this.writes = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  private async persist(next: TStoreFile): Promise<void> {
    const strict = next.version === CREATION_STORE_VERSION;
    try {
      await writeFileAtomic(this.path, `${JSON.stringify(next, null, 2)}\n`, undefined, strict);
    } catch (error) {
      // A successful rename followed by failed directory fsync leaves visibility uncertain.
      // No reads or queued writes may acknowledge an older snapshot in this process.
      if (strict) this.uncertain = true;
      throw error;
    }
    this.snapshot = next;
  }
}
