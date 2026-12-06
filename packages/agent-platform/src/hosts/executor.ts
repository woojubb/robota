import { createCommandClients } from '../adapters/rpc/client.js';
import { createExecutorEndpoint } from '../adapters/transport/executor-endpoint.js';
import type { ICapabilityExecutor } from '../application/ports.js';
import { RunWorker } from '../application/run-worker.js';
import type { TDataLink } from './split.js';

export interface IExecutorHostOptions {
  data: TDataLink;
  /** Opens this host's dispatch endpoint; the gateway's dispatcher presents it. */
  internalToken: string;
  executors: ICapabilityExecutor[];
  leaseMs?: number;
  heartbeatMs?: number;
}

/** The executor of a split deployment: it claims and settles runs through the data host and holds the credentials. */
export function createExecutorHost(
  options: IExecutorHostOptions,
): (req: Request) => Promise<Response> {
  const { ledger } = createCommandClients(options.data);
  const worker = new RunWorker(ledger, options.executors, {
    owner: crypto.randomUUID(),
    leaseMs: options.leaseMs ?? 45_000,
    heartbeatMs: options.heartbeatMs ?? 15_000,
  });
  return createExecutorEndpoint({ worker, internalToken: options.internalToken });
}
