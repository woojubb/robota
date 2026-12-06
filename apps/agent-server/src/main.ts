import { createExecutorHost, createStandaloneHost, httpDataLink } from '@robota-sdk/agent-platform';
import { createNodeSqliteStorage, serveFetch } from '@robota-sdk/agent-platform/node';
import { agentTurn, fixtureAgentTurn } from '@robota-sdk/agent-platform-robota';

import { readConfig } from './config.js';

const report = (error: unknown, context: string): void => {
  console.error(`${context} failed:`, error instanceof Error ? error.message : 'unknown error');
};

async function main(): Promise<void> {
  const config = readConfig(process.env);
  const binding =
    config.executor === 'fixture'
      ? fixtureAgentTurn()
      : agentTurn({
          models: config.models,
          defaultModel: config.defaultModel,
          provider: config.provider,
        });

  let handler: (req: Request) => Promise<Response>;
  if (config.role === 'executor') {
    handler = createExecutorHost({
      data: httpDataLink(config.dataUrl, config.internalToken),
      internalToken: config.internalToken,
      executors: [binding.executor],
    });
  } else {
    const { gateway } = createStandaloneHost({
      capabilities: [binding],
      operatorToken: config.operatorToken,
      report,
      ...(config.databasePath ? { storage: createNodeSqliteStorage(config.databasePath) } : {}),
    });
    setInterval(
      () => void gateway.sweep().catch((error: unknown) => report(error, 'recovery')),
      30_000,
    ).unref();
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
