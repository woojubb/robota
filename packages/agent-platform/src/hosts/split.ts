import { createCommandClients, type TDataLink } from '../adapters/rpc/client.js';
import { EXECUTOR_FACES, GATEWAY_FACES, type ICommandGrant } from '../adapters/rpc/commands.js';
import { createCommandHandler } from '../adapters/rpc/server.js';
import { Accounts } from '../application/accounts.js';
import { Backup } from '../application/backup.js';
import { Directory } from '../application/directory.js';
import { Keyring } from '../application/keyring.js';
import { Ledger } from '../application/ledger.js';
import type { IResourcePolicy } from '../application/resource-usage.js';
import { Members, type IMemberCeilings } from '../application/members.js';
import { Webhooks } from '../application/webhooks.js';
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
import { assembleGateway, type IGatewayHost, type IGatewayOptions } from './gateway.js';

export interface IDataHostOptions {
  storage: IRecordStorage;
  /** Tokens a gateway presents (accounts, projects, keys, intake, recovery, events). */
  gatewayTokens: readonly string[];
  /** Tokens an executor presents (claim, heartbeat, settle only). */
  executorTokens: readonly string[];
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

/**
 * The data host of a split deployment: it owns storage and runs the directory and ledger next to it.
 * Its endpoint must stay internal; each token opens only the faces its host needs.
 */
export function createDataHost(options: IDataHostOptions): {
  fetch: (req: Request) => Promise<Response>;
  directory: Directory;
  ledger: Ledger;
  accounts: Accounts;
  webhooks: Webhooks;
} {
  const secretBox = options.connectionKeys ? createSecretBox(options.connectionKeys) : undefined;
  const reserved = options.admission?.reserved ?? options.memberCeilings?.reserved;
  const directory = new Directory(options.storage, options.clock, {
    ...options.directory,
    ...(reserved ? { reserved } : {}),
    ...(secretBox ? { secretBox } : {}),
    onProjectRemoved: (projectId) => ledger.projectRemoved(projectId),
  });
  const accounts = new Accounts(options.storage, options.clock, {
    ...options.accounts,
    onProjectRemoved: (projectId) => ledger.projectRemoved(projectId),
  });
  const webhooks = new Webhooks(options.storage, {
    ...(secretBox ? { secretBox } : {}),
    ...(options.webhookFetch ? { send: options.webhookFetch } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.defer ? { defer: options.defer } : {}),
    ...(options.report ? { report: options.report } : {}),
  });
  const ledger = new Ledger(options.storage, {
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.admission ? { admission: options.admission } : {}),
    ...(options.resources ? { resources: options.resources } : {}),
    ...(options.runRetentionDays !== undefined
      ? { runRetentionDays: options.runRetentionDays }
      : {}),
    ...(secretBox ? { secretBox } : {}),
    onEvents: (projectId) => webhooks.notify(projectId),
  });
  const grants: ICommandGrant[] = [
    { tokens: options.gatewayTokens, faces: GATEWAY_FACES },
    { tokens: options.executorTokens, faces: EXECUTOR_FACES },
  ];
  const fetch = createCommandHandler(
    {
      directory,
      accounts,
      members: new Members(
        options.storage,
        { ...options.memberCeilings, ...(reserved ? { reserved } : {}) },
        options.clock,
        secretBox,
      ),
      intake: ledger,
      execution: ledger,
      recovery: ledger,
      events: ledger,
      webhooks,
      keyring: new Keyring(options.storage, secretBox),
      backup: new Backup(options.storage, secretBox),
    },
    { grants, ...(options.report ? { report: options.report } : {}) },
  );
  return { fetch, directory, ledger, accounts, webhooks };
}

/** A link to a data host over HTTP, or over any fetch-compatible binding a runtime provides. */
export function httpDataLink(
  url: string,
  token: string,
  doFetch: typeof fetch = (i, init) => fetch(i, init),
): TDataLink {
  return (body) =>
    doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body,
    });
}

/** The gateway of a split deployment: stateless, it reaches data through commands and runs through a dispatcher. */
export function createGatewayHost(options: IGatewayOptions & { data: TDataLink }): IGatewayHost {
  const { directory, intake, recovery, events, accounts, members, webhooks, keyring, backup } =
    createCommandClients(options.data);
  return assembleGateway(
    { directory, intake, recovery, events, accounts, members, webhooks, keyring, backup },
    options,
  );
}

export type { TDataLink };
