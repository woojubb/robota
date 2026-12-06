import { randomUUID } from 'node:crypto';

import { Authenticator } from '../application/authenticator.js';
import { createAgentTurnCapability } from '../application/capabilities/agent-turn.js';
import { CapabilityRegistry } from '../application/capabilities/registry.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import type { ICapabilityExecutor, IRecordStorage } from '../application/ports.js';
import { RunWorker } from '../application/run-worker.js';
import { InProcessDispatcher } from '../adapters/dispatch/in-process.js';
import { FixtureAgentTurn } from '../adapters/execution/fixture.js';
import { RobotaAgentTurn } from '../adapters/execution/robota.js';
import { MemoryStorage } from '../adapters/storage/memory.js';
import type { TAssets } from '../adapters/transport/assets.js';
import { createGateway, type IGateway } from '../adapters/transport/gateway.js';
import type { IServerConfig } from './config.js';
import type { TClock } from '../kernel/clock.js';

export interface ILocalHostOptions {
  config: Pick<
    IServerConfig,
    | 'operatorToken'
    | 'models'
    | 'defaultModel'
    | 'leaseMs'
    | 'heartbeatMs'
    | 'executor'
    | 'provider'
  >;
  storage?: IRecordStorage;
  executors?: ICapabilityExecutor[];
  assets?: TAssets;
  clock?: TClock;
}

/** Everything in one process: memory (or the given) storage, an in-process executor, and the gateway. */
export function createLocalHost(options: ILocalHostOptions): {
  gateway: IGateway;
  directory: Directory;
  ledger: Ledger;
} {
  const { config } = options;
  const storage = options.storage ?? new MemoryStorage();
  const directory = new Directory(storage, options.clock);
  const ledger = new Ledger(storage, options.clock);
  const executors = options.executors ?? [
    config.executor === 'fixture' ? new FixtureAgentTurn() : new RobotaAgentTurn(config.provider),
  ];
  const worker = new RunWorker(ledger, executors, {
    owner: randomUUID(),
    leaseMs: config.leaseMs,
    heartbeatMs: config.heartbeatMs,
  });
  const gateway = createGateway({
    directory,
    intake: ledger,
    recovery: ledger,
    dispatcher: new InProcessDispatcher(worker),
    authenticator: new Authenticator(directory, config.operatorToken),
    capabilities: new CapabilityRegistry([
      createAgentTurnCapability({ models: config.models, defaultModel: config.defaultModel }),
    ]),
    available: (id) =>
      executors.find((executor) => executor.capability === id)?.isAvailable() ?? false,
    ready: async () => void (await directory.listProjects()),
    ...(options.assets ? { assets: options.assets } : {}),
  });
  return { gateway, directory, ledger };
}
