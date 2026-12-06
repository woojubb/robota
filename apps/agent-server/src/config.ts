export type TRole = 'all' | 'api' | 'worker';

export interface IServerConfig {
  role: TRole;
  bind: string;
  port: number;
  operatorToken: string;
  internalToken?: string;
  workerUrl?: string;
  store: 'memory' | 'remote';
  /** Where the `remote` store sends its calls: the host that owns the data. */
  storeUrl?: string;
  executor: 'robota' | 'fixture';
  provider: { apiKey?: string; baseURL?: string };
  models: string[];
  defaultModel: string;
  leaseMs: number;
  redispatchAfterMs: number;
}

type Env = Record<string, string | undefined>;

function pick<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  fallback: T,
  name: string,
): T {
  if (value === undefined || value === '') return fallback;
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`${name} must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

/** Read the server configuration from the environment; every secret comes only from here. */
export function readConfig(env: Env): IServerConfig {
  const role = pick<TRole>(
    env.ROBOTA_SERVER_ROLE,
    ['all', 'api', 'worker'],
    'all',
    'ROBOTA_SERVER_ROLE',
  );
  const executor = pick(
    env.ROBOTA_SERVER_EXECUTOR,
    ['robota', 'fixture'],
    'robota',
    'ROBOTA_SERVER_EXECUTOR',
  );
  const store = pick(
    env.ROBOTA_SERVER_STORE,
    ['memory', 'remote'],
    'memory',
    'ROBOTA_SERVER_STORE',
  );
  const models =
    executor === 'fixture'
      ? ['fixture-echo']
      : (env.ROBOTA_SERVER_MODELS ?? '')
          .split(',')
          .map((model) => model.trim())
          .filter(Boolean);
  if (models.length === 0) throw new Error('ROBOTA_SERVER_MODELS must list at least one model');
  const defaultModel = env.ROBOTA_SERVER_DEFAULT_MODEL ?? models[0] ?? '';
  if (!models.includes(defaultModel)) {
    throw new Error('ROBOTA_SERVER_DEFAULT_MODEL must be one of ROBOTA_SERVER_MODELS');
  }
  const operatorToken = env.ROBOTA_SERVER_OPERATOR_TOKEN ?? '';
  if (role !== 'worker' && operatorToken.length < 16) {
    throw new Error('ROBOTA_SERVER_OPERATOR_TOKEN must be at least 16 characters');
  }
  const internalToken = env.ROBOTA_SERVER_INTERNAL_TOKEN;
  if (role !== 'all' && (internalToken ?? '').length < 16) {
    throw new Error('ROBOTA_SERVER_INTERNAL_TOKEN must be at least 16 characters');
  }
  if (role === 'api' && !env.ROBOTA_SERVER_WORKER_URL) {
    throw new Error('ROBOTA_SERVER_WORKER_URL is required for the api role');
  }
  if (store === 'memory' && role !== 'all') {
    throw new Error(
      'Separate api and worker roles need a shared store; use ROBOTA_SERVER_STORE=remote',
    );
  }
  if (store === 'remote' && !env.ROBOTA_SERVER_STORE_URL) {
    throw new Error('ROBOTA_SERVER_STORE_URL is required for the remote store');
  }
  const port = Number(env.PORT ?? env.ROBOTA_SERVER_PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
  return {
    role,
    bind: env.ROBOTA_SERVER_BIND ?? '127.0.0.1',
    port,
    operatorToken,
    ...(internalToken !== undefined ? { internalToken } : {}),
    ...(env.ROBOTA_SERVER_WORKER_URL !== undefined
      ? { workerUrl: env.ROBOTA_SERVER_WORKER_URL }
      : {}),
    store,
    ...(env.ROBOTA_SERVER_STORE_URL !== undefined ? { storeUrl: env.ROBOTA_SERVER_STORE_URL } : {}),
    executor,
    provider: {
      ...(env.ROBOTA_SERVER_PROVIDER_API_KEY ? { apiKey: env.ROBOTA_SERVER_PROVIDER_API_KEY } : {}),
      ...(env.ROBOTA_SERVER_PROVIDER_BASE_URL
        ? { baseURL: env.ROBOTA_SERVER_PROVIDER_BASE_URL }
        : {}),
    },
    models,
    defaultModel,
    leaseMs: 10 * 60_000,
    redispatchAfterMs: 60_000,
  };
}
