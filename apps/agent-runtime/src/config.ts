import { usesManagedModelOperations } from '@robota-sdk/agent-provider/openai';
import { readFileSync } from 'node:fs';

export interface Connector {
  id: string;
  url: string;
  tools: string[];
}

export interface ConnectorBinding {
  endpoint: string;
  bearerToken: string;
}
export function validBearer(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 8192 && /^[a-zA-Z0-9._~+/-]+=*$/.test(value);
}

export interface Recipe {
  instructions?: string;
  knowledge?: Array<{ title: string; text: string }>;
  connectors?: Connector[];
}

function object(value: unknown, fields: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => fields.includes(key))
  );
}

function bounded(value: unknown, chars: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= chars;
}

export const connectorId = /^[a-z][a-z0-9-]{0,30}$/;
const toolName = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;

export function parseRecipe(input: string): Recipe {
  if (Buffer.byteLength(input) > 65536) throw new Error('Recipe exceeds 64 KiB');
  const value: unknown = JSON.parse(input);
  if (
    !object(value, ['instructions', 'knowledge', 'connectors']) ||
    (value.instructions !== undefined && !bounded(value.instructions, 16384))
  )
    throw new Error('Invalid recipe');
  if (
    value.knowledge !== undefined &&
    (!Array.isArray(value.knowledge) ||
      value.knowledge.length > 64 ||
      !value.knowledge.every(
        (item: unknown) =>
          object(item, ['title', 'text']) && bounded(item.title, 256) && bounded(item.text, 16384),
      ))
  )
    throw new Error('Invalid knowledge collection');
  if (value.connectors !== undefined) {
    const seen = new Set<string>();
    if (!Array.isArray(value.connectors) || value.connectors.length > 8)
      throw new Error('Invalid connector collection');
    for (const entry of value.connectors as unknown[]) {
      if (
        !object(entry, ['id', 'url', 'tools']) ||
        typeof entry.id !== 'string' ||
        !connectorId.test(entry.id) ||
        seen.has(entry.id) ||
        !bounded(entry.url, 2048) ||
        !Array.isArray(entry.tools) ||
        entry.tools.length < 1 ||
        entry.tools.length > 8 ||
        new Set(entry.tools).size !== entry.tools.length ||
        !entry.tools.every((tool: unknown) => typeof tool === 'string' && toolName.test(tool))
      )
        throw new Error('Invalid connector');
      const url = new URL(entry.url);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search)
        throw new Error('Invalid connector endpoint');
      seen.add(entry.id);
    }
  }
  return value as Recipe;
}

function secret(env: NodeJS.ProcessEnv, key: string): string {
  if (env[key] && env[key + '_FILE']) throw new Error('Choose one secret source');
  const path = env[key + '_FILE'];
  const value = path ? readFileSync(path, 'utf8').trimEnd() : env[key];
  if (!value) throw new Error('Missing runtime credential');
  return value;
}

export function configuration(env: NodeJS.ProcessEnv) {
  if (env.ROBOTA_AGENT_PROVIDER !== undefined && env.ROBOTA_AGENT_PROVIDER !== 'openai')
    throw new Error('Unsupported provider');
  const token = secret(env, 'ROBOTA_AGENT_TOKEN');
  if (token.length < 32) throw new Error('Runtime token must have at least 32 characters');
  if (!bounded(env.ROBOTA_AGENT_MODEL, 200)) throw new Error('Missing model');
  const baseURL = env.ROBOTA_AGENT_BASE_URL;
  if (baseURL) {
    const url = new URL(baseURL);
    const local =
      url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
    if (
      (!local && url.protocol !== 'https:') ||
      url.username ||
      url.password ||
      url.hash ||
      url.search
    )
      throw new Error('Invalid provider endpoint');
  }
  const managedOperations = usesManagedModelOperations(env.ROBOTA_MODEL_OPERATIONS);
  if (managedOperations && !baseURL)
    throw new Error('Managed operations require a model relay URL');
  const connectorTokens: unknown = JSON.parse(env.ROBOTA_AGENT_CONNECTOR_TOKENS_JSON || '{}');
  if (
    !connectorTokens ||
    typeof connectorTokens !== 'object' ||
    Array.isArray(connectorTokens) ||
    !Object.entries(connectorTokens).every(
      ([id, value]) =>
        connectorId.test(id) &&
        object(value, ['endpoint', 'bearerToken']) &&
        typeof value.endpoint === 'string' &&
        URL.canParse(value.endpoint) &&
        new URL(value.endpoint).protocol === 'https:' &&
        validBearer(value.bearerToken),
    )
  )
    throw new Error('Invalid connector credential bindings');
  return {
    managedOperations,
    credentialGeneration: env.ROBOTA_MODEL_CREDENTIAL_GENERATION,
    model: env.ROBOTA_AGENT_MODEL,
    apiKey: secret(env, 'ROBOTA_AGENT_API_KEY'),
    baseURL,
    token,
    recipe: parseRecipe(env.ROBOTA_AGENT_RECIPE_JSON || '{}'),
    connectorTokens: Object.assign(
      Object.create(null) as Record<string, ConnectorBinding>,
      connectorTokens,
    ),
    bind: env.ROBOTA_AGENT_BIND || '127.0.0.1',
    stateDir: env.ROBOTA_AGENT_STATE_DIR || '/var/lib/robota-agent',
  };
}
