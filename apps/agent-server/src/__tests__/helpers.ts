import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { FixtureAgentTurn } from '../adapters/execution/fixture.js';
import { MemoryStorage } from '../adapters/storage/memory.js';
import { serveFetch } from '../adapters/transport/node.js';
import type { ICapabilityExecutor, IRecordStorage } from '../application/ports.js';
import { ServerClient } from '../client/client.js';
import { createLocalHost } from '../hosts/local.js';
import type { TClock } from '../kernel/clock.js';

export const OPERATOR = 'operator-token-for-tests';

export interface IHarness {
  client: ServerClient;
  baseUrl: string;
  host: ReturnType<typeof createLocalHost>;
  close(): Promise<void>;
}

export async function startHarness(
  options: {
    executors?: ICapabilityExecutor[];
    storage?: IRecordStorage;
    clock?: TClock;
    heartbeatMs?: number;
    leaseMs?: number;
  } = {},
): Promise<IHarness> {
  const host = createLocalHost({
    config: {
      operatorToken: OPERATOR,
      models: ['fixture-echo'],
      defaultModel: 'fixture-echo',
      leaseMs: options.leaseMs ?? 45_000,
      heartbeatMs: options.heartbeatMs ?? 15_000,
      executor: 'fixture',
      provider: {},
    },
    storage: options.storage ?? new MemoryStorage(),
    executors: options.executors ?? [new FixtureAgentTurn(20)],
    ...(options.clock ? { clock: options.clock } : {}),
  });
  const server: Server = await serveFetch((req) => host.gateway.fetch(req), {
    port: 0,
    bind: '127.0.0.1',
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    client: new ServerClient({ baseUrl, token: OPERATOR }),
    baseUrl,
    host,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
