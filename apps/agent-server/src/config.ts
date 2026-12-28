/**
 * The reference server's configuration, read only from the environment. `standalone` is one process;
 * `gateway`, `data` and `executor` are the three hosts of a split deployment.
 */
import type { TUniversalValue } from '@robota-sdk/agent-core';

export type TRole = 'standalone' | 'gateway' | 'data' | 'executor';

export interface IServerConfig {
  role: TRole;
  bind: string;
  port: number;
  /** standalone and data: where the SQLite database lives; empty keeps a standalone server in memory. */
  databasePath: string;
  /** standalone and gateway: operator credentials (several, for rotation). */
  operatorTokens: string[];
  /** standalone and gateway: signs account sessions; without it no one signs in to the console. */
  sessionSecret: string;
  /** standalone and data: whether anyone may sign up. */
  signUp: boolean;
  /** standalone and data: the keyring sealing connection secrets; without it connections carry none. */
  connectionKeys: string;
  /** standalone and data: runs queued or running at once across every project. */
  maxActiveRuns: number;
  /** data: tokens it accepts from gateways and from executors. */
  gatewayTokens: string[];
  executorTokens: string[];
  /** gateway and executor: where the data host answers and the token this host presents to it. */
  dataUrl: string;
  dataToken: string;
  /** gateway: where an executor answers and the token presented to it; executor: tokens it accepts. */
  executorUrl: string;
  dispatchTokens: string[];
  executor: 'robota' | 'fixture';
  /** With the fixture executor: how long each stand-in answer takes, to rehearse long segments. */
  fixtureDelayMs: number;
  /** The model provider: its type, and the options its definition takes, such as each model's limits. */
  provider: {
    type: string;
    apiKey?: string;
    baseURL?: string;
    options?: Record<string, TUniversalValue>;
  };
  models: string[];
  defaultModel: string;
  /** Optional model gateway search. A configured SearXNG endpoint can work independently. */
  webSearch: '' | 'vercel-ai-gateway';
  searxngUrl?: string;
  projectWeb?: boolean;
  /** Reached only on the executor's private container network. */
  browser?: boolean;
  kmaKey?: string;
  metNorway?: boolean;
}

type Env = Record<string, string | undefined>;

const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

function need(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function jsonObject(name: string, text: string): Record<string, TUniversalValue> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // Refused below, by name: the parser's own message would quote the value.
  }
  need(
    value !== null && typeof value === 'object' && !Array.isArray(value),
    `${name} must be a JSON object`,
  );
  return value as Record<string, TUniversalValue>;
}

export function readConfig(env: Env): IServerConfig {
  const role = (env.ROBOTA_SERVER_ROLE ?? 'standalone') as TRole;
  need(
    ['standalone', 'gateway', 'data', 'executor'].includes(role),
    'ROBOTA_SERVER_ROLE must be standalone, gateway, data or executor',
  );
  const executor = (env.ROBOTA_SERVER_EXECUTOR ?? 'robota') as IServerConfig['executor'];
  need(
    executor === 'robota' || executor === 'fixture',
    'ROBOTA_SERVER_EXECUTOR must be robota or fixture',
  );
  const webSearch = (env.ROBOTA_SERVER_WEB_SEARCH ?? '') as IServerConfig['webSearch'];
  need(
    ['', 'vercel-ai-gateway'].includes(webSearch),
    'ROBOTA_SERVER_WEB_SEARCH must be vercel-ai-gateway or empty',
  );
  const models = executor === 'fixture' ? ['fixture-echo'] : list(env.ROBOTA_SERVER_MODELS);
  const config: IServerConfig = {
    role,
    bind: env.ROBOTA_SERVER_BIND ?? '127.0.0.1',
    port: Number(env.PORT ?? env.ROBOTA_SERVER_PORT ?? 8080),
    databasePath: env.ROBOTA_SERVER_DB_PATH ?? '',
    operatorTokens: list(env.ROBOTA_SERVER_OPERATOR_TOKENS),
    sessionSecret: env.ROBOTA_SERVER_SESSION_SECRET ?? '',
    signUp: (env.ROBOTA_SERVER_SIGN_UP ?? 'open') === 'open',
    connectionKeys: env.ROBOTA_SERVER_CONNECTION_KEYS ?? '',
    maxActiveRuns: Number(env.ROBOTA_SERVER_MAX_ACTIVE_RUNS ?? 16),
    gatewayTokens: list(env.ROBOTA_SERVER_GATEWAY_TOKENS),
    executorTokens: list(env.ROBOTA_SERVER_EXECUTOR_TOKENS),
    dataUrl: env.ROBOTA_SERVER_DATA_URL ?? '',
    dataToken: env.ROBOTA_SERVER_DATA_TOKEN ?? '',
    executorUrl: env.ROBOTA_SERVER_EXECUTOR_URL ?? '',
    dispatchTokens: list(env.ROBOTA_SERVER_DISPATCH_TOKENS),
    executor,
    fixtureDelayMs: Number(env.ROBOTA_SERVER_FIXTURE_DELAY_MS ?? 0),
    provider: {
      type: env.ROBOTA_SERVER_PROVIDER ?? 'openai',
      ...(env.ROBOTA_SERVER_PROVIDER_API_KEY ? { apiKey: env.ROBOTA_SERVER_PROVIDER_API_KEY } : {}),
      ...(env.ROBOTA_SERVER_PROVIDER_BASE_URL
        ? { baseURL: env.ROBOTA_SERVER_PROVIDER_BASE_URL }
        : {}),
      ...(env.ROBOTA_SERVER_PROVIDER_OPTIONS
        ? {
            options: jsonObject(
              'ROBOTA_SERVER_PROVIDER_OPTIONS',
              env.ROBOTA_SERVER_PROVIDER_OPTIONS,
            ),
          }
        : {}),
    },
    models,
    defaultModel: env.ROBOTA_SERVER_DEFAULT_MODEL ?? models[0] ?? '',
    webSearch,
    projectWeb: env.ROBOTA_SERVER_PROJECT_WEB === '1',
    ...(env.ROBOTA_SERVER_BROWSER === '1' && role === 'executor' ? { browser: true } : {}),
    searxngUrl: env.ROBOTA_SERVER_SEARXNG_URL,
    kmaKey: env.ROBOTA_SERVER_KMA_KEY,
    metNorway: env.ROBOTA_SERVER_MET_NORWAY === '1',
  };
  if (config.searxngUrl) {
    const url = URL.parse(config.searxngUrl);
    need(
      !!url &&
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash,
      'ROBOTA_SERVER_SEARXNG_URL must be a trusted HTTPS search endpoint without credentials or query',
    );
  }
  need(Number.isInteger(config.port) && config.port > 0 && config.port < 65536, 'Invalid port');
  if (role !== 'data') need(models.length > 0, 'ROBOTA_SERVER_MODELS must list at least one model');
  if (role === 'standalone' || role === 'gateway')
    need(config.operatorTokens.length > 0, 'ROBOTA_SERVER_OPERATOR_TOKENS is required');
  if (config.sessionSecret !== '')
    need(
      config.sessionSecret.length >= 32,
      'ROBOTA_SERVER_SESSION_SECRET needs at least 32 characters',
    );
  need(
    ['open', 'closed'].includes(env.ROBOTA_SERVER_SIGN_UP ?? 'open'),
    'ROBOTA_SERVER_SIGN_UP must be open or closed',
  );
  if (role === 'data') {
    need(config.databasePath !== '', 'ROBOTA_SERVER_DB_PATH is required for the data role');
    need(
      config.gatewayTokens.length > 0 && config.executorTokens.length > 0,
      'The data role needs ROBOTA_SERVER_GATEWAY_TOKENS and ROBOTA_SERVER_EXECUTOR_TOKENS',
    );
  }
  if (role === 'gateway' || role === 'executor')
    need(
      config.dataUrl !== '' && config.dataToken !== '',
      'ROBOTA_SERVER_DATA_URL and ROBOTA_SERVER_DATA_TOKEN are required',
    );
  if (role === 'gateway')
    need(
      config.executorUrl !== '' && config.dispatchTokens.length > 0,
      'The gateway role needs ROBOTA_SERVER_EXECUTOR_URL and ROBOTA_SERVER_DISPATCH_TOKENS',
    );
  if (webSearch !== '' && executor === 'robota' && (role === 'standalone' || role === 'executor'))
    need(
      config.provider.type === webSearch,
      'ROBOTA_SERVER_WEB_SEARCH uses the key of the provider, so ROBOTA_SERVER_PROVIDER must be the same service',
    );
  if (role === 'executor')
    need(
      config.dispatchTokens.length > 0,
      'ROBOTA_SERVER_DISPATCH_TOKENS is required for the executor role',
    );
  return config;
}
