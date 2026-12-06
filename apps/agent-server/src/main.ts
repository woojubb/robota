import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';

import { createApiHandler } from './api/server.js';
import { readConfig, type IServerConfig } from './config.js';
import { FixtureExecutor } from './execution/fixture-executor.js';
import { RobotaExecutor } from './execution/robota-executor.js';
import { Platform } from './platform/platform.js';
import type { IPlatformStore } from './platform/store.js';
import { MemoryStore } from './store/memory.js';
import { RemoteStore } from './store/remote.js';
import { HttpDispatcher, InProcessDispatcher } from './worker/dispatch.js';
import { createWorkerHandler } from './worker/http.js';
import { RunWorker, type IRunDispatcher } from './worker/worker.js';

function openStore(config: IServerConfig): IPlatformStore {
  if (config.store === 'memory') return new MemoryStore();
  return new RemoteStore(config.storeUrl ?? '');
}

async function main(): Promise<void> {
  const config = readConfig(process.env);
  const store = openStore(config);
  const executor =
    config.executor === 'fixture' ? new FixtureExecutor() : new RobotaExecutor(config.provider);
  const worker = new RunWorker(store, executor, {
    owner: randomUUID(),
    leaseMs: config.leaseMs,
    redispatchAfterMs: config.redispatchAfterMs,
  });

  let handler;
  if (config.role === 'worker') {
    const dispatcher = new InProcessDispatcher(worker);
    handler = createWorkerHandler({
      worker,
      dispatcher,
      internalToken: config.internalToken ?? '',
    });
  } else {
    const dispatcher: IRunDispatcher =
      config.role === 'api'
        ? new HttpDispatcher(config.workerUrl ?? '', config.internalToken ?? '')
        : new InProcessDispatcher(worker);
    handler = createApiHandler({
      platform: new Platform(store, { models: config.models, defaultModel: config.defaultModel }),
      executor,
      dispatcher,
      ...(config.role === 'all' ? { worker } : {}),
      operatorToken: config.operatorToken,
      consoleDir: join(dirname(process.argv[1] ?? '.'), 'console'),
    });
  }

  const server = createServer((req, res) => {
    void handler(req, res);
  });
  server.requestTimeout = 0;
  server.listen(config.port, config.bind, () => {
    console.log(
      `robota-agent-server role=${config.role} executor=${executor.kind} port=${config.port}`,
    );
  });
  const stop = (): void => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'startup failed');
  process.exit(1);
});
