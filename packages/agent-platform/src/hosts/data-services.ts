import { Accounts } from '../application/accounts.js';
import { Backup } from '../application/backup.js';
import { Directory } from '../application/directory.js';
import { Keyring } from '../application/keyring.js';
import { Ledger } from '../application/ledger.js';
import type { IResourcePolicy } from '../application/resource-usage.js';
import { Members, type IMemberCeilings } from '../application/members.js';
import { Webhooks } from '../adapters/http/webhooks.js';
import type {
  IAccountsOptions,
  IAdmissionPolicy,
  IDirectoryOptions,
  IRecordStorage,
  TDefer,
  TReportError,
} from '../application/ports.js';
import type { TClock } from '../kernel/clock.js';
import { createSecretBox } from '../kernel/secret-box.js';

export interface IDataServiceOptions {
  directory?: IDirectoryOptions;
  /**
   * The keyring that seals connection secrets at rest (`id:base64key`, comma-separated, the last one
   * seals). Only the data host holds it; without it no connection can carry secrets.
   */
  connectionKeys?: string;
  /**
   * How webhook deliveries leave the data host; on a network with private addresses, one that refuses
   * them. Webhooks also need the keyring, which seals their signing secrets.
   */
  webhookFetch?: typeof fetch;
  accounts?: IAccountsOptions;
  admission?: IAdmissionPolicy;
  /** The ceilings `admission` keeps on members, told to them in their projects' usage. */
  memberCeilings?: IMemberCeilings;
  /** Finished runs older than this many days are deleted by the recovery sweep; absent keeps them. */
  runRetentionDays?: number;
  resources?: IResourcePolicy;
  /** Takes each webhook delivery a run change starts, which the command that changed the run does not wait for. */
  defer?: TDefer;
  clock?: TClock;
  report?: TReportError;
}

/** The same storage transaction boundary and lifecycle callbacks apply in either topology. */
export function createDataServices(storage: IRecordStorage, options: IDataServiceOptions) {
  const secretBox = options.connectionKeys ? createSecretBox(options.connectionKeys) : undefined;
  const reserved = options.admission?.reserved ?? options.memberCeilings?.reserved;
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
  const onProjectRemoved = (projectId: string) => ledger.projectRemoved(projectId);
  const directory = new Directory(storage, options.clock, {
    ...options.directory,
    ...(reserved ? { reserved } : {}),
    ...(secretBox ? { secretBox } : {}),
    onProjectRemoved,
  });
  const accounts = new Accounts(storage, options.clock, {
    ...options.accounts,
    onProjectRemoved,
  });
  const services = {
    directory,
    accounts,
    webhooks,
    members: new Members(
      storage,
      { ...options.memberCeilings, ...(reserved ? { reserved } : {}) },
      options.clock,
      secretBox,
    ),
    intake: ledger,
    recovery: ledger,
    events: ledger,
    keyring: new Keyring(storage, secretBox),
    backup: new Backup(storage, secretBox),
  };
  return { ledger, services };
}

/** The local services a host exposes to its owner. RPC access stays scoped to its grants. */
export interface ILocalServices {
  directory: Directory;
  ledger: Ledger;
  accounts: Accounts;
  webhooks: Webhooks;
}
