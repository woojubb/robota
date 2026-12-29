import {
  HttpDispatcher,
  createDataHost,
  deploymentRunCap,
  createGatewayHost,
  createStandaloneHost,
  httpDataLink,
} from '@robota-sdk/agent-platform';
import { createNodeSqliteStorage } from '@robota-sdk/agent-platform/node';
import {
  agentRunOffer,
  agentTurnOffer,
  createMcpConnectionKind,
  createAgentProfileKind,
  egressFetch,
  mcpSignInOffer,
  mcpToolsOffer,
} from '@robota-sdk/agent-platform-robota';

import type { IServerConfig } from './config.js';
import { bindings, composeExecutor, mcpEgress } from './executor.js';
import { webOffer } from './web-offer.js';
import { hostedResources } from './resource-policy.js';
import { report, serve, type IComposed } from './serve.js';

const CONSOLE_TITLE = 'Robota Platform';

/**
 * Projects define MCP servers once and their agent runs name them; a server behind OAuth is signed in
 * from the console, with discovery and token calls through the same egress.
 */
const connectionKinds = (config: IServerConfig) => [
  createAgentProfileKind(webOffer(config)),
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

function compose(config: IServerConfig): IComposed {
  switch (config.role) {
    case 'data':
      return createDataHost({
        resources: hostedResources,
        directory: { lockConnectionKinds: true },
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
      return composeExecutor(config);
    case 'gateway': {
      const gateway = createGatewayHost({
        data: httpDataLink(config.dataUrl, config.dataToken),
        dispatcher: new HttpDispatcher(config.executorUrl, config.dispatchTokens[0] ?? ''),
        // The executor holds the credential; a run it cannot serve settles as `unavailable`.
        capabilities: [
          agentRunOffer(
            {
              models: config.models,
              defaultModel: config.defaultModel,
              ...webOffer(config),
              observation: config.executor === 'fixture' || !!config.kmaKey,
              forecast: config.executor === 'fixture' || !!config.kmaKey || !!config.metNorway,
            },
            () => true,
          ),
          agentTurnOffer({ models: config.models, defaultModel: config.defaultModel }, () => true),
          mcpToolsOffer(() => true),
          mcpSignInOffer(() => true),
        ],
        connectionKinds: connectionKinds(config),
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
        resources: hostedResources,
        directory: { lockConnectionKinds: true },
        capabilities: bindings(config),
        connectionKinds: connectionKinds(config),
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

serve(compose);
