import { InProcessDispatcher } from '../adapters/dispatch/in-process.js';
import { MemoryStorage } from '../adapters/storage/memory.js';
import { Accounts } from '../application/accounts.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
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
  accounts?: IAccountsOptions;
  admission?: IAdmissionPolicy;
  leaseMs?: number;
  heartbeatMs?: number;
}

/** One long-running process holds the data, executes runs and serves the gateway. */
export function createStandaloneHost(
  options: IStandaloneHostOptions,
): IGatewayHost & { directory: Directory; ledger: Ledger; accounts: Accounts } {
  options.capabilities.forEach(assertBinding);
  const storage = options.storage ?? new MemoryStorage();
  const secretBox = options.connectionKeys ? createSecretBox(options.connectionKeys) : undefined;
  const directory = new Directory(storage, options.clock, {
    ...options.directory,
    ...(secretBox ? { secretBox } : {}),
  });
  const accounts = new Accounts(storage, options.clock, options.accounts);
  const ledger = new Ledger(storage, {
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.admission ? { admission: options.admission } : {}),
    ...(secretBox ? { secretBox } : {}),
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
    { directory, intake: ledger, recovery: ledger, events: ledger, accounts },
    {
      ...options,
      capabilities: options.capabilities.map(offerOf),
      dispatcher: new InProcessDispatcher(worker, options.report),
    },
  );
  return { ...gateway, directory, ledger, accounts };
}
