import { createCommandClients } from '../adapters/rpc/client.js';
import { createCommandHandler } from '../adapters/rpc/server.js';
import type { TAssets } from '../adapters/transport/assets.js';
import { createGateway, type IGateway } from '../adapters/transport/gateway.js';
import { KeyAuthenticator } from '../application/authenticator.js';
import { CapabilityRegistry } from '../application/capabilities/registry.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import type {
  IAuthenticator,
  ICapabilityOffer,
  IRecordStorage,
  IRunDispatcher,
  TReportError,
} from '../application/ports.js';
import type { TClock } from '../kernel/clock.js';
import { consoleAssets } from './console.js';

/** How a gateway or executor reaches the data host: one JSON command per call. */
export type TDataLink = (body: string) => Promise<Response>;

/**
 * The data host of a split deployment: it owns storage and runs the directory and ledger next to it.
 * Its endpoint controls every project, so it must stay internal and opens only to the shared token.
 */
export function createDataHost(options: {
  storage: IRecordStorage;
  token: string;
  clock?: TClock;
  report?: TReportError;
}) {
  const directory = new Directory(options.storage, options.clock);
  const ledger = new Ledger(options.storage, options.clock);
  return createCommandHandler(
    { directory, ledger },
    { token: options.token, ...(options.report ? { report: options.report } : {}) },
  );
}

/** A link to a data host over HTTP (or any fetch-compatible transport, such as a runtime binding). */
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

export interface IGatewayHostOptions {
  data: TDataLink;
  dispatcher: IRunDispatcher;
  /** What the gateway offers; the executors live elsewhere, so it knows only whether each can run. */
  capabilities: ICapabilityOffer[];
  operatorToken?: string;
  authenticator?: IAuthenticator;
  assets?: TAssets | null;
  report?: TReportError;
}

/** The gateway of a split deployment: stateless, it reaches data through commands and runs through a dispatcher. */
export function createGatewayHost(options: IGatewayHostOptions): IGateway {
  const { directory, ledger } = createCommandClients(options.data);
  const assets = options.assets === undefined ? consoleAssets() : (options.assets ?? undefined);
  return createGateway({
    directory,
    intake: ledger,
    recovery: ledger,
    dispatcher: options.dispatcher,
    authenticator:
      options.authenticator ?? new KeyAuthenticator(directory, options.operatorToken ?? ''),
    capabilities: new CapabilityRegistry(options.capabilities),
    ...(options.report ? { report: options.report } : {}),
    ...(assets ? { assets } : {}),
  });
}
