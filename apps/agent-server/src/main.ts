import {
  HttpDispatcher,
  MAX_COMMAND_BYTES,
  createDataHost,
  deploymentRunCap,
  createExecutorHost,
  createGatewayHost,
  createStandaloneHost,
  httpDataLink,
} from '@robota-sdk/agent-platform';
import { createNodeHttpEgress } from '@robota-sdk/agent-mcp/node';
import { createNodeSqliteStorage, serveFetch } from '@robota-sdk/agent-platform/node';
import {
  agentRun,
  agentRunOffer,
  agentTurn,
  agentTurnOffer,
  fixtureAgentRun,
  fixtureAgentTurn,
  createMcpConnectionKind,
  egressFetch,
  mcpSignInExchange,
  mcpSignInOffer,
  mcpTools,
  mcpToolsOffer,
} from '@robota-sdk/agent-platform-robota';

import { readConfig, type IServerConfig } from './config.js';

const report = (error: unknown, context: string): void => {
  console.error(`${context} failed:`, error instanceof Error ? error.message : 'unknown error');
};

const CONSOLE_TITLE = 'Robota Platform';

// MCP servers are reached only through the Node egress, which refuses private destinations.
const mcpEgress = () => createNodeHttpEgress();

/**
 * Projects define MCP servers once and their agent runs name them; a server behind OAuth is signed in
 * from the console, with discovery and token calls through the same egress.
 */
const CONNECTION_KINDS = [
  createMcpConnectionKind({ signIn: { fetch: egressFetch(mcpEgress), clientName: CONSOLE_TITLE } }),
];

/** Webhook deliveries take the same egress: a project's address may not reach this host's network. */
const webhookFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  const egress = mcpEgress();
  const refusal = await egress.admit(new URL(url));
  if (refusal) throw new Error('The webhook address is not one this platform may reach');
  const carrier = egress.open(url);
  try {
    const response = await carrier.fetch(url, init);
    // Only the status matters; the body is released before the carrier closes.
    await response.body?.cancel().catch(() => undefined);
    return new Response(null, { status: response.status });
  } finally {
    await carrier.close();
  }
};

/**
 * The agent loop, the single model turn, the MCP tool listing and the sign-in exchange; the first two
 * on the provider or on their deterministic stand-ins.
 */
function bindings(config: IServerConfig) {
  const mcp = [mcpTools(mcpEgress), mcpSignInExchange(mcpEgress)];
  if (config.executor === 'fixture')
    return [
      fixtureAgentRun(config.fixtureDelayMs),
      fixtureAgentTurn(config.fixtureDelayMs),
      ...mcp,
    ];
  const models = { models: config.models, defaultModel: config.defaultModel };
  return [
    agentRun({ ...models, provider: { ...config.provider, mcpEgress } }),
    agentTurn({ ...models, provider: config.provider }),
    ...mcp,
  ];
}

/** The served handler, and for an executor what to finish before the process stops. */
interface IComposed {
  fetch: (req: Request) => Promise<Response>;
  drain?: () => Promise<void>;
}

function compose(config: IServerConfig): IComposed {
  switch (config.role) {
    case 'data':
      return createDataHost({
        storage: createNodeSqliteStorage(config.databasePath),
        gatewayTokens: config.gatewayTokens,
        executorTokens: config.executorTokens,
        ...(config.connectionKeys ? { connectionKeys: config.connectionKeys } : {}),
        admission: deploymentRunCap(config.maxActiveRuns),
        webhookFetch,
        accounts: { signUp: config.signUp },
        report,
      });
    case 'executor':
      return createExecutorHost({
        data: httpDataLink(config.dataUrl, config.dataToken),
        dispatchTokens: config.dispatchTokens,
        executors: bindings(config).map((binding) => binding.executor),
        report,
      });
    case 'gateway': {
      const gateway = createGatewayHost({
        data: httpDataLink(config.dataUrl, config.dataToken),
        dispatcher: new HttpDispatcher(config.executorUrl, config.dispatchTokens[0] ?? ''),
        // The executor holds the credential; a run it cannot serve settles as `unavailable`.
        capabilities: [
          agentRunOffer({ models: config.models, defaultModel: config.defaultModel }, () => true),
          agentTurnOffer({ models: config.models, defaultModel: config.defaultModel }, () => true),
          mcpToolsOffer(() => true),
          mcpSignInOffer(() => true),
        ],
        connectionKinds: CONNECTION_KINDS,
        operatorTokens: config.operatorTokens,
        ...(config.sessionSecret ? { sessionSecret: config.sessionSecret } : {}),
        consoleTitle: CONSOLE_TITLE,
        report,
      });
      setInterval(
        () => void gateway.sweep().catch((error: unknown) => report(error, 'recovery')),
        30_000,
      ).unref();
      return gateway;
    }
    default: {
      const host = createStandaloneHost({
        capabilities: bindings(config),
        connectionKinds: CONNECTION_KINDS,
        operatorTokens: config.operatorTokens,
        ...(config.sessionSecret ? { sessionSecret: config.sessionSecret } : {}),
        ...(config.connectionKeys ? { connectionKeys: config.connectionKeys } : {}),
        admission: deploymentRunCap(config.maxActiveRuns),
        webhookFetch,
        accounts: { signUp: config.signUp },
        consoleTitle: CONSOLE_TITLE,
        report,
        ...(config.databasePath ? { storage: createNodeSqliteStorage(config.databasePath) } : {}),
      });
      setInterval(
        () => void host.sweep().catch((error: unknown) => report(error, 'recovery')),
        30_000,
      ).unref();
      return host;
    }
  }
}

/** Inside the fifteen minutes a host gives a stopping process, past the ten a segment may run. */
const DRAIN_LIMIT_MS = 14 * 60_000;

async function main(): Promise<void> {
  const config = readConfig(process.env);
  const host = compose(config);
  const server = await serveFetch(host.fetch, {
    port: config.port,
    bind: config.bind,
    // A data host takes whole commands, such as a run's outcome, which may exceed a public request.
    ...(config.role === 'data' ? { maxBodyBytes: MAX_COMMAND_BYTES } : {}),
  });
  console.log(
    `robota-agent-server role=${config.role} executor=${config.executor} port=${config.port}`,
  );
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    // An executor first settles the segments it took, which end within their time limit; the listener
    // stays open meanwhile so new dispatches get its refusal rather than a dropped connection.
    setTimeout(() => process.exit(0), DRAIN_LIMIT_MS).unref();
    void (host.drain?.() ?? Promise.resolve())
      .catch((error: unknown) => report(error, 'drain'))
      .finally(() => {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 10_000).unref();
      });
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'startup failed');
  process.exit(1);
});
