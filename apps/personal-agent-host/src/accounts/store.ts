import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { HostError } from '../errors.js';
import {
  assertOwnerOnly,
  confirmFileDurable,
  ensurePrivateDir,
  isNotFound,
  writeFileAtomic,
} from '../fs-util.js';
import { type IMaintenanceOperation, parseMaintenanceOperation } from './maintenance-operation.js';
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
const MAINTENANCE_STORE_VERSION = 5;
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
    | { version: typeof OPERATION_STORE_VERSION; providerOperations: IProviderOperation[] }
    | {
        version: typeof MAINTENANCE_STORE_VERSION;
        providerOperations: IProviderOperation[];
        maintenanceOperations: IMaintenanceOperation[];
      }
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
    version !== MAINTENANCE_STORE_VERSION
  ) {
    throw new HostError('store-corrupt', `${path} has an unsupported version`);
  }
  if (typeof file.installId !== 'string' || !INSTALL_ID.test(file.installId)) {
    throw new HostError('store-corrupt', `${path} has an invalid install id`);
  }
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
  if (version !== OPERATION_STORE_VERSION && version !== MAINTENANCE_STORE_VERSION) {
    if ('providerOperations' in file) {
      throw new HostError(
        'store-corrupt',
        `${path} has provider operations before their store version`,
      );
    }
    if ('maintenanceOperations' in file)
      throw new HostError(
        'store-corrupt',
        `${path} has maintenance operations before their store version`,
      );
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
  if (version === OPERATION_STORE_VERSION) {
    if ('maintenanceOperations' in file)
      throw new HostError(
        'store-corrupt',
        `${path} has maintenance operations before their store version`,
      );
    return { ...state, version, providerOperations };
  }
  if (!Array.isArray(file.maintenanceOperations)) {
    throw new HostError('store-corrupt', `${path} must hold a maintenance operations list`);
  }
  const maintenanceKeys = new Set<string>();
  const maintenanceOperations = file.maintenanceOperations.map((entry: unknown, index) => {
    const operation = parseMaintenanceOperation(entry, `${path} maintenanceOperations[${index}]`);
    const key = operationKey(operation);
    if (maintenanceKeys.has(key))
      throw new HostError('store-corrupt', `${path} repeats a maintenance operation`);
    maintenanceKeys.add(key);
    return operation;
  });
  const pendingAccounts = new Set<string>();
  for (const operation of maintenanceOperations) {
    if (operation.status !== 'prepared') continue;
    const account = accounts.find((entry) => entry.id === operation.accountId);
    const provider = providerOperations.find(
      (entry) => operationKey(entry) === operationKey(operation),
    );
    if (
      pendingAccounts.has(operation.accountId) ||
      account?.createdAt !== operation.accountCreatedAt ||
      (account.providerRevision ?? null) !== operation.expectedRevision ||
      provider?.status !== 'prepared' ||
      provider.accountCreatedAt !== operation.accountCreatedAt ||
      provider.expectedRevision !== operation.expectedRevision
    )
      throw new HostError('store-corrupt', `${path} has an inconsistent maintenance reservation`);
    pendingAccounts.add(operation.accountId);
  }
  return { ...state, version, providerOperations, maintenanceOperations };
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

/** Account records in one owner-only file, written atomically and checked on every load. */
export class AccountStore {
  private writes: Promise<void> = Promise.resolve();
  private uncertain = false;

  private constructor(
    private readonly path: string,
    private file: TStoreFile,
  ) {}

  static async open(stateDir: string): Promise<AccountStore> {
    await ensurePrivateDir(stateDir);
    const path = join(stateDir, 'accounts.json');
    try {
      await assertOwnerOnly(path, 'Account store');
      const file = parseStore(await readFile(path, 'utf8'), path);
      if (file.version === MAINTENANCE_STORE_VERSION) {
        try {
          await confirmFileDurable(path);
        } catch {
          throw new HostError('store-corrupt', 'Account store durability cannot be confirmed');
        }
      }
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
    this.assertAvailable();
    return this.file.installId;
  }

  get minimumAccountCreationTime(): number {
    this.assertAvailable();
    return (this.file.latestDeletedAccountCreatedAt ?? Number.NEGATIVE_INFINITY) + 1;
  }

  list(): IAccountRecord[] {
    this.assertAvailable();
    return this.file.accounts.map((a) => structuredClone(a));
  }

  get(id: string): IAccountRecord | undefined {
    this.assertAvailable();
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
      if (
        this.maintenanceOperations.some(
          (item) => item.accountId === input.id && item.status === 'prepared',
        ) &&
        !isDeepStrictEqual(this.get(input.id), input)
      ) {
        throw new HostError('busy', 'The account has a pending maintenance operation');
      }
      const accounts = withAccount(this.file.accounts, input);
      if (this.file.version === LEGACY_STORE_VERSION && input.providerRevision !== undefined) {
        await this.persist({ ...this.file, version: REVISION_STORE_VERSION, accounts });
      } else {
        await this.persist({ ...this.file, accounts });
      }
    });
  }

  remove(id: string): Promise<void> {
    return this.write(async () => {
      if (
        this.maintenanceOperations.some(
          (item) => item.accountId === id && item.status === 'prepared',
        )
      ) {
        throw new HostError('busy', 'The account has a pending maintenance operation');
      }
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
      const key = operationKey(next);
      const previous = this.providerOperations.find((entry) => operationKey(entry) === key);
      // Recover snapshots written before cancellation was fenced, without permitting a new commit.
      const restoringPreviousProvider =
        previous !== undefined &&
        (previous.status === 'running' || previous.status === 'recovery_required') &&
        (next.status === 'recovery_required' || next.status === 'rolled_back') &&
        accountInput === undefined;
      if (
        this.maintenanceOperations.some(
          (item) => item.accountId === next.accountId && item.status === 'prepared',
        ) &&
        !isDeepStrictEqual(previous, next)
      ) {
        throw new HostError('busy', 'The account has a pending maintenance operation');
      }
      if (
        this.maintenanceOperations.some(
          (item) =>
            item.accountId === next.accountId && item.accountCreatedAt === next.accountCreatedAt,
        ) &&
        previous !== undefined &&
        !isDeepStrictEqual(previous, next) &&
        next.status !== 'cancelled' &&
        !restoringPreviousProvider
      ) {
        throw new HostError(
          'conflict',
          'The provider operation requires verified maintenance integration',
        );
      }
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
      const accounts =
        record === undefined ? this.file.accounts : withAccount(this.file.accounts, record);
      if (this.file.version === MAINTENANCE_STORE_VERSION) {
        await this.persist({ ...this.file, accounts, providerOperations });
      } else {
        await this.persist({
          ...this.file,
          version: OPERATION_STORE_VERSION,
          accounts,
          providerOperations,
        });
      }
    });
  }

  private get providerOperations(): IProviderOperation[] {
    this.assertAvailable();
    return this.file.version === OPERATION_STORE_VERSION ||
      this.file.version === MAINTENANCE_STORE_VERSION
      ? this.file.providerOperations
      : [];
  }

  getMaintenanceOperation(
    accountId: string,
    operationId: string,
  ): IMaintenanceOperation | undefined {
    const found = this.maintenanceOperations.find(
      (item) => item.accountId === accountId && item.operationId === operationId,
    );
    return found === undefined ? undefined : structuredClone(found);
  }

  listMaintenanceOperations(): IMaintenanceOperation[] {
    return structuredClone(this.maintenanceOperations);
  }

  /** Persists only inert reservations or cancellation tombstones. It cannot certify a freeze. */
  putMaintenanceOperation(operation: IMaintenanceOperation): Promise<void> {
    const input = structuredClone(operation);
    return this.write(async () => {
      const next = parseMaintenanceOperation(input, 'Maintenance operation');
      const previous = this.maintenanceOperations.find(
        (item) => operationKey(item) === operationKey(next),
      );
      if (previous?.status === 'cancelled') {
        if (isDeepStrictEqual(previous, next)) return;
        throw new HostError('conflict', 'The maintenance operation has a final outcome');
      }
      if (
        previous !== undefined &&
        (previous.accountCreatedAt !== next.accountCreatedAt ||
          previous.expectedRevision !== next.expectedRevision ||
          previous.containerId !== next.containerId ||
          previous.processGeneration !== next.processGeneration ||
          previous.createdAt !== next.createdAt ||
          Date.parse(next.updatedAt) < Date.parse(previous.updatedAt) ||
          next.status !== 'cancelled')
      )
        throw new HostError('conflict', 'The maintenance operation intent cannot change');
      const account = this.get(next.accountId);
      if (
        account?.createdAt !== next.accountCreatedAt ||
        (account.providerRevision ?? null) !== next.expectedRevision
      ) {
        throw new HostError('conflict', 'The maintenance operation no longer matches the account');
      }
      if (
        this.providerOperations.some(
          (item) =>
            item.accountId === next.accountId &&
            item.accountCreatedAt === next.accountCreatedAt &&
            (item.status === 'running' || item.status === 'recovery_required'),
        )
      ) {
        throw new HostError('busy', 'The account has a provider operation requiring recovery');
      }
      if (next.status === 'prepared') {
        const provider = this.getProviderOperation(next.accountId, next.operationId);
        if (
          provider?.status !== 'prepared' ||
          provider.accountCreatedAt !== next.accountCreatedAt ||
          provider.expectedRevision !== next.expectedRevision
        ) {
          throw new HostError('conflict', 'A matching prepared provider operation is required');
        }
        if (
          this.maintenanceOperations.some(
            (item) => item.accountId === next.accountId && item.status === 'prepared',
          )
        ) {
          throw new HostError('busy', 'The account has a pending maintenance operation');
        }
      }
      const maintenanceOperations = this.maintenanceOperations.filter(
        (item) => operationKey(item) !== operationKey(next),
      );
      maintenanceOperations.push(next);
      await this.persist({
        ...this.file,
        version: MAINTENANCE_STORE_VERSION,
        providerOperations: this.providerOperations,
        maintenanceOperations,
      });
    });
  }

  private get maintenanceOperations(): IMaintenanceOperation[] {
    this.assertAvailable();
    return this.file.version === MAINTENANCE_STORE_VERSION ? this.file.maintenanceOperations : [];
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

  private write(operation: () => Promise<void>): Promise<void> {
    const pending = this.writes.then(() => {
      this.assertAvailable();
      return operation();
    });
    this.writes = pending.catch(() => undefined);
    return pending;
  }

  private async persist(next: TStoreFile): Promise<void> {
    try {
      await writeFileAtomic(this.path, `${JSON.stringify(next, null, 2)}\n`, undefined, {
        strictDirectorySync: next.version === MAINTENANCE_STORE_VERSION,
      });
    } catch (error) {
      if (next.version !== MAINTENANCE_STORE_VERSION) throw error;
      // The rename may already have happened, so neither the old in-memory view nor a successful
      // write can be assumed. Do not answer from stale state until the host reopens the file.
      this.uncertain = true;
      throw new HostError(
        'store-corrupt',
        'Account store durability is uncertain; restart the host',
      );
    }
    this.file = next;
  }

  private assertAvailable(): void {
    if (this.uncertain)
      throw new HostError(
        'store-corrupt',
        'Account store durability is uncertain; restart the host',
      );
  }
}
