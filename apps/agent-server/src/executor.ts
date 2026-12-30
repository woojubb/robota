import { createExecutorHost, httpDataLink } from '@robota-sdk/agent-platform';
import { createNodeHttpEgress } from '@robota-sdk/agent-mcp/node';
import {
  agentRun,
  agentTurn,
  fixtureAgentRun,
  fixtureAgentTurn,
  mcpSignInExchange,
  mcpTools,
  type IWebAccess,
} from '@robota-sdk/agent-platform-robota';

import type { IServerConfig } from './config.js';
import { providerFactory, type IPatience } from './provider.js';
import { report, type IComposed } from './serve.js';
import { browserReader } from './browser-reader.js';
import { webPageReader } from './web-page.js';
import { createObservation } from './observation.js';
import { createForecast } from './forecast.js';
import { webOffer } from './web-offer.js';
import { preferredSearch } from './preferred-search.js';
import { gatewayWebSearch } from './web-search.js';

import { supply } from './supply.js';

// MCP servers are reached only through the Node egress, which refuses private destinations.
export const mcpEgress = () => createNodeHttpEgress();

/** Search on configured services in order. Only an explicitly configured gateway can spend model credits. */
function webAccess({
  webSearch,
  provider,
  defaultModel,
  searxngUrl,
  browser,
  dataToken,
}: IServerConfig): {
  web?: IWebAccess;
} {
  if (!searxngUrl && (webSearch === '' || !provider.apiKey)) return {};
  const routing = provider.options?.routing as Record<string, unknown> | undefined;
  const gateway =
    webSearch && provider.apiKey
      ? gatewayWebSearch({
          apiKey: provider.apiKey,
          model: defaultModel,
          ...(routing ? { routing } : {}),
          report,
        })
      : undefined;
  const search = preferredSearch({ searxngUrl, gateway });
  return {
    web: {
      search,
      freeSearchOnly: !gateway,
      readPage: webPageReader(),
      ...(browser && dataToken
        ? {
            browser: browserReader(dataToken),
            testBrowser: browserReader(dataToken, {}, fetch, 'test'),
          }
        : {}),
    },
  };
}

/**
 * The agent loop, the single model turn, the MCP tool listing and the sign-in exchange; the first two
 * on the provider or on their deterministic stand-ins.
 */
export function bindings(config: IServerConfig, patience?: IPatience) {
  const mcp = [mcpTools(mcpEgress), mcpSignInExchange(mcpEgress)];
  if (config.executor === 'fixture')
    return [
      fixtureAgentRun(config.fixtureDelayMs, webOffer(config).projectWeb),
      fixtureAgentTurn(config.fixtureDelayMs),
      ...mcp,
    ];
  const models = { models: config.models, defaultModel: config.defaultModel };
  const createProvider = providerFactory(config, patience);
  const { model, longContext } = supply.catalog;
  const contextWindow = config.models.includes(model)
    ? (createProvider?.(model).modelLimits?.(model)?.contextWindow ?? 0)
    : 0;
  const provider = createProvider
    ? {
        createProvider,
        supply: { model, longThreshold: longContext.aboveInputTokensIncludingCache, contextWindow },
      }
    : {};
  return [
    agentRun({
      ...models,
      ...webOffer(config),
      provider: {
        ...provider,
        ...webAccess(config),
        mcpEgress,
        ...(config.kmaKey ? { observation: createObservation({ kmaKey: config.kmaKey }) } : {}),
        ...(config.metNorway || config.kmaKey
          ? {
              forecast: createForecast({
                kmaKey: config.kmaKey,
                metNorway: config.metNorway,
              }),
            }
          : {}),
      },
    }),
    agentTurn({ ...models, provider }),
    ...mcp,
  ];
}

export function composeExecutor(config: IServerConfig): IComposed {
  return createExecutorHost({
    data: httpDataLink(config.dataUrl, config.dataToken),
    dispatchTokens: config.dispatchTokens,
    executors: bindings(config).map((binding) => binding.executor),
    report,
  });
}
