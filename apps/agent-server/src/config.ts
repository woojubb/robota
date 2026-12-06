export type TRole = 'standalone' | 'executor';

export interface IServerConfig {
  role: TRole;
  bind: string;
  port: number;
  /** Standalone: where the SQLite database lives; empty keeps everything in memory. */
  databasePath: string;
  operatorToken: string;
  /** Executor: the token shared with the gateway's dispatcher and the data host, and where the data host answers. */
  internalToken: string;
  dataUrl: string;
  executor: 'robota' | 'fixture';
  provider: { apiKey?: string; baseURL?: string };
  models: string[];
  defaultModel: string;
}

type Env = Record<string, string | undefined>;

function pick<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  fallback: T,
  name: string,
): T {
  if (value === undefined || value === '') return fallback;
  if (!(allowed as readonly string[]).includes(value))
    throw new Error(`${name} must be one of ${allowed.join(', ')}`);
  return value as T;
}

/** Read the configuration from the environment; every secret comes only from here. */
export function readConfig(env: Env): IServerConfig {
  const role = pick<TRole>(
    env.ROBOTA_SERVER_ROLE,
    ['standalone', 'executor'],
    'standalone',
    'ROBOTA_SERVER_ROLE',
  );
  const executor = pick(
    env.ROBOTA_SERVER_EXECUTOR,
    ['robota', 'fixture'],
    'robota',
    'ROBOTA_SERVER_EXECUTOR',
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
  const config: IServerConfig = {
    role,
    bind: env.ROBOTA_SERVER_BIND ?? '127.0.0.1',
    port: Number(env.PORT ?? env.ROBOTA_SERVER_PORT ?? 8080),
    databasePath: env.ROBOTA_SERVER_DB_PATH ?? '',
    operatorToken: env.ROBOTA_SERVER_OPERATOR_TOKEN ?? '',
    internalToken: env.ROBOTA_SERVER_INTERNAL_TOKEN ?? '',
    dataUrl: env.ROBOTA_SERVER_DATA_URL ?? '',
    executor,
    provider: {
      ...(env.ROBOTA_SERVER_PROVIDER_API_KEY ? { apiKey: env.ROBOTA_SERVER_PROVIDER_API_KEY } : {}),
      ...(env.ROBOTA_SERVER_PROVIDER_BASE_URL
        ? { baseURL: env.ROBOTA_SERVER_PROVIDER_BASE_URL }
        : {}),
    },
    models,
    defaultModel,
  };
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
    throw new Error('Invalid port');
  if (role === 'executor' && (config.internalToken.length < 16 || config.dataUrl === '')) {
    throw new Error(
      'The executor role needs ROBOTA_SERVER_INTERNAL_TOKEN (16+ characters) and ROBOTA_SERVER_DATA_URL',
    );
  }
  return config;
}
