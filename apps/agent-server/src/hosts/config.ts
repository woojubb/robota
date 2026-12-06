export type TRole = 'local' | 'executor';

export interface IServerConfig {
  role: TRole;
  bind: string;
  port: number;
  /** Local role: the credential for management routes. */
  operatorToken: string;
  /** Executor role: the token that opens its dispatch endpoint, and where the data host answers. */
  internalToken: string;
  dataUrl: string;
  executor: 'robota' | 'fixture';
  provider: { apiKey?: string; baseURL?: string };
  models: string[];
  defaultModel: string;
  leaseMs: number;
  heartbeatMs: number;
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
    ['local', 'executor'],
    'local',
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
  if (!models.includes(defaultModel))
    throw new Error('ROBOTA_SERVER_DEFAULT_MODEL must be one of ROBOTA_SERVER_MODELS');
  const operatorToken = env.ROBOTA_SERVER_OPERATOR_TOKEN ?? '';
  if (role === 'local' && operatorToken.length < 16) {
    throw new Error('ROBOTA_SERVER_OPERATOR_TOKEN must be at least 16 characters');
  }
  const internalToken = env.ROBOTA_SERVER_INTERNAL_TOKEN ?? '';
  const dataUrl = env.ROBOTA_SERVER_DATA_URL ?? '';
  if (role === 'executor' && (internalToken.length < 16 || dataUrl === '')) {
    throw new Error(
      'The executor role needs ROBOTA_SERVER_INTERNAL_TOKEN (16+ characters) and ROBOTA_SERVER_DATA_URL',
    );
  }
  const port = Number(env.PORT ?? env.ROBOTA_SERVER_PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
  return {
    role,
    bind: env.ROBOTA_SERVER_BIND ?? '127.0.0.1',
    port,
    operatorToken,
    internalToken,
    dataUrl,
    executor,
    provider: {
      ...(env.ROBOTA_SERVER_PROVIDER_API_KEY ? { apiKey: env.ROBOTA_SERVER_PROVIDER_API_KEY } : {}),
      ...(env.ROBOTA_SERVER_PROVIDER_BASE_URL
        ? { baseURL: env.ROBOTA_SERVER_PROVIDER_BASE_URL }
        : {}),
    },
    models,
    defaultModel,
    leaseMs: 45_000,
    heartbeatMs: 15_000,
  };
}
