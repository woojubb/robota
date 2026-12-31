import {
  type IGatewayHost,
  HttpDispatcher,
  createDataHost,
  deploymentRunCap,
  createGatewayHost,
  createStandaloneHost,
  httpDataLink,
} from '@robota-sdk/agent-platform';
import { createNodeSqliteStorage } from '@robota-sdk/agent-platform/node';
import { egressFetch } from '@robota-sdk/agent-platform-robota';
import { hostedCapabilities, hostedConnections, hostedDirectory } from './hosted.js';
import { PLATFORM_NAME, presentation } from './console/index.js';

import type { IServerConfig } from './config.js';
import { bindings, composeExecutor, mcpEgress } from './executor.js';
import { webOffer } from './web-offer.js';
import { hostedResources } from './resource-policy.js';
import { report, serve, type IComposed } from './serve.js';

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

function dataServices(config: IServerConfig) {
  return {
    resources: hostedResources,
    directory: hostedDirectory,
    ...(config.connectionKeys ? { connectionKeys: config.connectionKeys } : {}),
    admission: deploymentRunCap(config.maxActiveRuns),
    webhookFetch,
    accounts: { signUp: config.signUp },
    report,
  };
}

function serveGateway(host: IGatewayHost): IComposed {
  setInterval(
    () => void host.sweep().catch((error: unknown) => report(error, 'recovery')),
    30_000,
  ).unref();
  return host;
}

function compose(config: IServerConfig): IComposed {
  if (config.role === 'data') {
    return createDataHost({
      ...dataServices(config),
      storage: createNodeSqliteStorage(config.databasePath),
      gatewayTokens: config.gatewayTokens,
      executorTokens: config.executorTokens,
    });
  }
  if (config.role === 'executor') return composeExecutor(config);

  const web = webOffer(config);
  const gateway = {
    ...presentation({}),
    connectionKinds: hostedConnections(web, PLATFORM_NAME, egressFetch(mcpEgress)),
    operatorTokens: config.operatorTokens,
    ...(config.sessionSecret ? { sessionSecret: config.sessionSecret } : {}),
    report,
  };
  if (config.role === 'gateway') {
    return serveGateway(
      createGatewayHost({
        ...gateway,
        data: httpDataLink(config.dataUrl, config.dataToken),
        dispatcher: new HttpDispatcher(config.executorUrl, config.dispatchTokens[0] ?? ''),
        capabilities: hostedCapabilities({
          models: config.models,
          defaultModel: config.defaultModel,
          ...web,
          observation: config.executor === 'fixture' || !!config.kmaKey,
          forecast: config.executor === 'fixture' || !!config.kmaKey || !!config.metNorway,
        }),
      }),
    );
  }
  return serveGateway(
    createStandaloneHost({
      ...gateway,
      ...dataServices(config),
      capabilities: bindings(config),
      ...(config.databasePath ? { storage: createNodeSqliteStorage(config.databasePath) } : {}),
    }),
  );
}

serve(compose);
