import { dirname, join } from 'node:path';

import { fileAssets, serveFetch } from './adapters/transport/node.js';
import { readConfig } from './hosts/config.js';
import { createExecutorHost } from './hosts/executor.js';
import { createLocalHost } from './hosts/local.js';

async function main(): Promise<void> {
  const config = readConfig(process.env);
  let handler: (req: Request) => Promise<Response>;
  if (config.role === 'executor') {
    handler = createExecutorHost(config);
  } else {
    const { gateway } = createLocalHost({
      config,
      assets: fileAssets(join(dirname(process.argv[1] ?? '.'), 'console')),
    });
    setInterval(() => void gateway.sweep().catch(() => undefined), 30_000).unref();
    handler = (req) => gateway.fetch(req);
  }
  const server = await serveFetch(handler, { port: config.port, bind: config.bind });
  console.log(
    `robota-agent-server role=${config.role} executor=${config.executor} port=${config.port}`,
  );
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
