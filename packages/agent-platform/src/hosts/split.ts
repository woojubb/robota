import { createCommandClients, type TDataLink } from '../adapters/rpc/client.js';
import { EXECUTOR_FACES, GATEWAY_FACES, type ICommandGrant } from '../adapters/rpc/commands.js';
import { createCommandHandler } from '../adapters/rpc/server.js';
import type { IRecordStorage } from '../application/ports.js';
import {
  createDataServices,
  type IDataServiceOptions,
  type ILocalServices,
} from './data-services.js';
import { assembleGateway, type IGatewayHost, type IGatewayOptions } from './gateway.js';

export interface IDataHostOptions extends IDataServiceOptions {
  storage: IRecordStorage;
  /** Tokens a gateway presents (accounts, projects, keys, intake, recovery, events). */
  gatewayTokens: readonly string[];
  /** Tokens an executor presents (claim, heartbeat, settle only). */
  executorTokens: readonly string[];
}

/**
 * The data host of a split deployment: it owns storage and runs the directory and ledger next to it.
 * Its endpoint must stay internal; each token opens only the faces its host needs.
 */
export function createDataHost(options: IDataHostOptions): {
  fetch: (req: Request) => Promise<Response>;
} & ILocalServices {
  const { ledger, services } = createDataServices(options.storage, options);
  const grants: ICommandGrant[] = [
    { tokens: options.gatewayTokens, faces: GATEWAY_FACES },
    { tokens: options.executorTokens, faces: EXECUTOR_FACES },
  ];
  const fetch = createCommandHandler(
    { ...services, execution: ledger },
    { grants, ...(options.report ? { report: options.report } : {}) },
  );
  const { directory, accounts, webhooks } = services;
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
