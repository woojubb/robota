import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createApiHandler } from '../api/server.js';
import { ServerClient } from '../client/client.js';
import { FixtureExecutor } from '../execution/fixture-executor.js';
import type { IRunExecutor } from '../execution/types.js';
import { Platform } from '../platform/platform.js';
import type { IPlatformStore } from '../platform/store.js';
import { MemoryStore } from '../store/memory.js';
import { InProcessDispatcher } from '../worker/dispatch.js';
import { RunWorker } from '../worker/worker.js';

export const OPERATOR = 'operator-token-for-tests';

export interface IHarness {
  client: ServerClient;
  store: IPlatformStore;
  worker: RunWorker;
  platform: Platform;
  close(): Promise<void>;
}

export async function startHarness(
  options: { executor?: IRunExecutor; store?: IPlatformStore; now?: () => Date } = {},
): Promise<IHarness> {
  const store = options.store ?? new MemoryStore();
  const executor = options.executor ?? new FixtureExecutor();
  const platform = new Platform(store, {
    models: ['fixture-echo'],
    defaultModel: 'fixture-echo',
    ...(options.now ? { now: options.now } : {}),
  });
  const worker = new RunWorker(store, executor, {
    owner: 'test-worker',
    leaseMs: 60_000,
    redispatchAfterMs: 1_000,
    ...(options.now ? { now: options.now } : {}),
  });
  const dispatcher = new InProcessDispatcher(worker);
  const handler = createApiHandler({
    platform,
    executor,
    dispatcher,
    worker,
    operatorToken: OPERATOR,
    sweepEveryMs: 3_600_000,
  });
  const server: Server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    client: new ServerClient({ baseUrl: `http://127.0.0.1:${port}`, token: OPERATOR }),
    store,
    worker,
    platform,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
