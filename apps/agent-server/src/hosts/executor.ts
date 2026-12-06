import { randomUUID } from 'node:crypto';

import { RunWorker } from '../application/run-worker.js';
import { FixtureAgentTurn } from '../adapters/execution/fixture.js';
import { RobotaAgentTurn } from '../adapters/execution/robota.js';
import { createCommandClients } from '../adapters/rpc/client.js';
import { createExecutorEndpoint } from '../adapters/transport/executor-endpoint.js';
import type { IServerConfig } from './config.js';

/** The executor alone: it claims and settles runs through the data host and holds the provider credential. */
export function createExecutorHost(
  config: Pick<
    IServerConfig,
    'dataUrl' | 'internalToken' | 'executor' | 'provider' | 'leaseMs' | 'heartbeatMs'
  >,
  doFetch: typeof fetch = (input, init) => fetch(input, init),
): (req: Request) => Promise<Response> {
  const { ledger } = createCommandClients((body) =>
    doFetch(config.dataUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    }),
  );
  const worker = new RunWorker(
    ledger,
    [config.executor === 'fixture' ? new FixtureAgentTurn() : new RobotaAgentTurn(config.provider)],
    { owner: randomUUID(), leaseMs: config.leaseMs, heartbeatMs: config.heartbeatMs },
  );
  return createExecutorEndpoint({ worker, internalToken: config.internalToken });
}
