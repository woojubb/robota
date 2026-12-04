import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { HostError } from '../errors.js';
import { assertOwnerOnly, ensurePrivateDir, isNotFound, writeFileAtomic } from '../fs-util.js';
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
    version !== RELEASE_STORE_VERSION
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
    if (account.release !== undefined && version !== RELEASE_STORE_VERSION)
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
  if (version !== OPERATION_STORE_VERSION && version !== RELEASE_STORE_VERSION) {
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

/** Account records in one owner-only file, written atomically and checked on every load. */
export class AccountStore {
  private writes: Promise<void> = Promise.resolve();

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
      const accounts = withAccount(this.file.accounts, input);
      if (input.release && this.file.version !== RELEASE_STORE_VERSION) {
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
      await this.persist({
        ...this.file,
        version:
          this.file.version === RELEASE_STORE_VERSION
            ? RELEASE_STORE_VERSION
            : OPERATION_STORE_VERSION,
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

  private write(operation: () => Promise<void>): Promise<void> {
    const pending = this.writes.then(operation);
    this.writes = pending.catch(() => undefined);
    return pending;
  }

  private async persist(next: TStoreFile): Promise<void> {
    await writeFileAtomic(this.path, `${JSON.stringify(next, null, 2)}\n`);
    this.file = next;
  }
}
