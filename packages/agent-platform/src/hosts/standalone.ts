import { InProcessDispatcher } from '../adapters/dispatch/in-process.js';
import { MemoryStorage } from '../adapters/storage/memory.js';
import {
  assertBinding,
  offerOf,
  type ICapabilityBinding,
  type IRecordStorage,
} from '../application/ports.js';
import { RunWorker } from '../application/run-worker.js';
import {
  createDataServices,
  type IDataServiceOptions,
  type ILocalServices,
} from './data-services.js';
import { assembleGateway, type IGatewayHost, type IGatewayOptions } from './gateway.js';

export interface IStandaloneHostOptions
  extends Omit<IGatewayOptions, 'capabilities' | 'dispatcher'>, IDataServiceOptions {
  /** What this host offers: each capability with the executor that runs it. */
  capabilities: ICapabilityBinding[];
  /** Defaults to memory, which is for tests and trials. */
  storage?: IRecordStorage;
  leaseMs?: number;
  heartbeatMs?: number;
}

/** One long-running process holds the data, executes runs and serves the gateway. */
export function createStandaloneHost(
  options: IStandaloneHostOptions,
): IGatewayHost & ILocalServices {
  options.capabilities.forEach(assertBinding);
  const { ledger, services } = createDataServices(options.storage ?? new MemoryStorage(), options);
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
  const gateway = assembleGateway(services, {
    ...options,
    capabilities: options.capabilities.map(offerOf),
    dispatcher: new InProcessDispatcher(worker, options.report),
  });
  const { directory, accounts, webhooks } = services;
  return { ...gateway, directory, ledger, accounts, webhooks };
}
