import { InProcessDispatcher } from '../adapters/dispatch/in-process.js';
import { MemoryStorage } from '../adapters/storage/memory.js';
import type { TAssets } from '../adapters/transport/assets.js';
import { createGateway, type IGateway } from '../adapters/transport/gateway.js';
import { KeyAuthenticator } from '../application/authenticator.js';
import { CapabilityRegistry } from '../application/capabilities/registry.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import {
  offerOf,
  type IAuthenticator,
  type ICapabilityBinding,
  type IRecordStorage,
  type TReportError,
} from '../application/ports.js';
import { RunWorker } from '../application/run-worker.js';
import type { TClock } from '../kernel/clock.js';
import { consoleAssets } from './console.js';

export interface IStandaloneHostOptions {
  /** What this host offers: each capability with the executor that runs it. */
  capabilities: ICapabilityBinding[];
  /** The default key authenticator needs an operator token; pass `authenticator` to bring your own. */
  operatorToken?: string;
  authenticator?: IAuthenticator;
  /** Defaults to memory, which is for tests and trials. */
  storage?: IRecordStorage;
  /** Defaults to the embedded console; `null` serves none. */
  assets?: TAssets | null;
  clock?: TClock;
  report?: TReportError;
  leaseMs?: number;
  heartbeatMs?: number;
}

/** One process holds the data, executes runs and serves the gateway. */
export function createStandaloneHost(options: IStandaloneHostOptions): {
  gateway: IGateway;
  directory: Directory;
  ledger: Ledger;
} {
  const storage = options.storage ?? new MemoryStorage();
  const directory = new Directory(storage, options.clock);
  const ledger = new Ledger(storage, options.clock);
  const worker = new RunWorker(
    ledger,
    options.capabilities.map((binding) => binding.executor),
    {
      owner: crypto.randomUUID(),
      leaseMs: options.leaseMs ?? 45_000,
      heartbeatMs: options.heartbeatMs ?? 15_000,
    },
  );
  const assets = options.assets === undefined ? consoleAssets() : (options.assets ?? undefined);
  const gateway = createGateway({
    directory,
    intake: ledger,
    recovery: ledger,
    dispatcher: new InProcessDispatcher(worker),
    authenticator:
      options.authenticator ?? new KeyAuthenticator(directory, options.operatorToken ?? ''),
    capabilities: new CapabilityRegistry(options.capabilities.map(offerOf)),
    ...(options.report ? { report: options.report } : {}),
    ...(assets ? { assets } : {}),
  });
  return { gateway, directory, ledger };
}
