import { createCommandClients, type TDataLink } from '../adapters/rpc/client.js';
import { createExecutorEndpoint } from '../adapters/transport/executor-endpoint.js';
import type { ICapabilityExecutor, TDefer, TReportError } from '../application/ports.js';
import { RunWorker } from '../application/run-worker.js';

export interface IExecutorHostOptions {
  /** Its link to the data host, presenting an executor token (claim, heartbeat and settle only). */
  data: TDataLink;
  /** Tokens a dispatcher presents to this host. */
  dispatchTokens: readonly string[];
  executors: ICapabilityExecutor[];
  respond?: 'accepted' | 'settled';
  leaseMs?: number;
  heartbeatMs?: number;
  defer?: TDefer;
  report?: TReportError;
}

/** The executor of a split deployment: it holds the capability credentials and nothing else. */
export function createExecutorHost(
  options: IExecutorHostOptions,
): (req: Request) => Promise<Response> {
  const { execution } = createCommandClients(options.data);
  const worker = new RunWorker(execution, options.executors, {
    owner: crypto.randomUUID(),
    leaseMs: options.leaseMs ?? 45_000,
    heartbeatMs: options.heartbeatMs ?? 15_000,
    ...(options.report ? { report: options.report } : {}),
  });
  return createExecutorEndpoint({
    worker,
    tokens: options.dispatchTokens,
    ...(options.respond ? { respond: options.respond } : {}),
    ...(options.defer ? { defer: options.defer } : {}),
    ...(options.report ? { report: options.report } : {}),
  });
}
