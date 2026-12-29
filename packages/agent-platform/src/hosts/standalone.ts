import { InProcessDispatcher } from '../adapters/dispatch/in-process.js';
import { MemoryStorage } from '../adapters/storage/memory.js';
import { Accounts } from '../application/accounts.js';
import { Backup } from '../application/backup.js';
import { Directory } from '../application/directory.js';
import { Keyring } from '../application/keyring.js';
import { Ledger } from '../application/ledger.js';
import type { IResourcePolicy } from '../application/resource-usage.js';
import { Members, type IMemberCeilings } from '../application/members.js';
import {
  assertBinding,
  offerOf,
  type IAccountsOptions,
  type IAdmissionPolicy,
  type ICapabilityBinding,
  type IDirectoryOptions,
  type IRecordStorage,
} from '../application/ports.js';
import { RunWorker } from '../application/run-worker.js';
import { Webhooks } from '../application/webhooks.js';
import { createSecretBox } from '../kernel/secret-box.js';
import { assembleGateway, type IGatewayHost, type IGatewayOptions } from './gateway.js';

export interface IStandaloneHostOptions extends Omit<
  IGatewayOptions,
  'capabilities' | 'dispatcher'
> {
  /** What this host offers: each capability with the executor that runs it. */
  capabilities: ICapabilityBinding[];
  /** Defaults to memory, which is for tests and trials. */
  storage?: IRecordStorage;
  directory?: IDirectoryOptions;
  /**
   * The keyring that seals connection secrets at rest (`id:base64key`, comma-separated, the last one
   * seals). Without it a project can still define connections, but none with secrets.
   */
  connectionKeys?: string;
  /**
   * How webhook deliveries leave the host; on a network with private addresses, one that refuses them.
   * Webhooks also need the keyring, which seals their signing secrets.
   */
  webhookFetch?: typeof fetch;
  accounts?: IAccountsOptions;
  admission?: IAdmissionPolicy;
  /** The ceilings `admission` keeps on members, told to them in their projects' usage. */
  memberCeilings?: IMemberCeilings;
  /** Finished runs older than this many days are deleted by the recovery sweep; absent keeps them. */
  runRetentionDays?: number;
  resources?: IResourcePolicy;
  leaseMs?: number;
  heartbeatMs?: number;
}

/** One long-running process holds the data, executes runs and serves the gateway. */
export function createStandaloneHost(options: IStandaloneHostOptions): IGatewayHost & {
  directory: Directory;
  ledger: Ledger;
  accounts: Accounts;
  webhooks: Webhooks;
} {
  options.capabilities.forEach(assertBinding);
  const storage = options.storage ?? new MemoryStorage();
  const secretBox = options.connectionKeys ? createSecretBox(options.connectionKeys) : undefined;
  const reserved = options.admission?.reserved ?? options.memberCeilings?.reserved;
  const directory = new Directory(storage, options.clock, {
    ...options.directory,
    ...(reserved ? { reserved } : {}),
    ...(secretBox ? { secretBox } : {}),
    onProjectRemoved: (projectId) => ledger.projectRemoved(projectId),
  });
  const accounts = new Accounts(storage, options.clock, {
    ...options.accounts,
    onProjectRemoved: (projectId) => ledger.projectRemoved(projectId),
  });
  const webhooks = new Webhooks(storage, {
    ...(secretBox ? { secretBox } : {}),
    ...(options.webhookFetch ? { send: options.webhookFetch } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.defer ? { defer: options.defer } : {}),
    ...(options.report ? { report: options.report } : {}),
  });
  const ledger = new Ledger(storage, {
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.admission ? { admission: options.admission } : {}),
    ...(options.resources ? { resources: options.resources } : {}),
    ...(options.runRetentionDays !== undefined
      ? { runRetentionDays: options.runRetentionDays }
      : {}),
    ...(secretBox ? { secretBox } : {}),
    onEvents: (projectId) => webhooks.notify(projectId),
  });
  const worker = new RunWorker(
    ledger,
    options.capabilities.map((binding) => binding.executor),
    {
      owner: crypto.randomUUID(),
      leaseMs: options.leaseMs ?? 45_000,
      heartbeatMs: options.heartbeatMs ?? 15_000,
      ...(options.report ? { report: options.report } : {}),
    },
  );
  const gateway = assembleGateway(
    {
      directory,
      intake: ledger,
      recovery: ledger,
      events: ledger,
      accounts,
      members: new Members(
        storage,
        { ...options.memberCeilings, ...(reserved ? { reserved } : {}) },
        options.clock,
        secretBox,
      ),
      webhooks,
      keyring: new Keyring(storage, secretBox),
      backup: new Backup(storage, secretBox),
    },
    {
      ...options,
      capabilities: options.capabilities.map(offerOf),
      dispatcher: new InProcessDispatcher(worker, options.report),
    },
  );
  return { ...gateway, directory, ledger, accounts, webhooks };
}
