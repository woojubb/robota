import { createCommandClients, type TDataLink } from '../adapters/rpc/client.js';
import { EXECUTOR_FACES, GATEWAY_FACES, type ICommandGrant } from '../adapters/rpc/commands.js';
import { createCommandHandler } from '../adapters/rpc/server.js';
import { Accounts } from '../application/accounts.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import type {
  IAccountsOptions,
  IAdmissionPolicy,
  IDirectoryOptions,
  IRecordStorage,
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
  accounts?: IAccountsOptions;
  admission?: IAdmissionPolicy;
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
} {
  const secretBox = options.connectionKeys ? createSecretBox(options.connectionKeys) : undefined;
  const directory = new Directory(options.storage, options.clock, {
    ...options.directory,
    ...(secretBox ? { secretBox } : {}),
  });
  const accounts = new Accounts(options.storage, options.clock, options.accounts);
  const ledger = new Ledger(options.storage, {
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.admission ? { admission: options.admission } : {}),
    ...(secretBox ? { secretBox } : {}),
  });
  const grants: ICommandGrant[] = [
    { tokens: options.gatewayTokens, faces: GATEWAY_FACES },
    { tokens: options.executorTokens, faces: EXECUTOR_FACES },
  ];
  const fetch = createCommandHandler(
    { directory, accounts, intake: ledger, execution: ledger, recovery: ledger, events: ledger },
    { grants, ...(options.report ? { report: options.report } : {}) },
  );
  return { fetch, directory, ledger, accounts };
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
  const { directory, intake, recovery, events, accounts } = createCommandClients(options.data);
  return assembleGateway({ directory, intake, recovery, events, accounts }, options);
}

export type { TDataLink };
