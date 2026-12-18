/**
 * The provider profile the personal agent talks to, and where it is stored.
 *
 * The provider key is never stored: a profile names the environment variable that holds it, and the
 * key is read from the environment when a provider is built.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ensureStateDir } from '../base/host/node/state-dir.js';

import type { TUniversalValue } from '@robota-sdk/agent-core';

export interface IProviderProfile {
  /** A provider definition type (or alias), such as `anthropic`, `openai` or `openai-compatible`. */
  readonly type: string;
  readonly model: string;
  readonly baseURL?: string;
  /** The environment variable that holds the API key; the key itself is never written. */
  readonly apiKeyEnv?: string;
  /**
   * What the operator states to the provider, read by its definition. `models` is keyed by model ID and
   * states `contextWindow`, `maxOutput` and `price`: the way to give a window to a model no provider
   * table lists, such as one reached through a gateway or a local server.
   */
  readonly options?: Readonly<Record<string, TUniversalValue>>;
}

export interface IPersonalAgentConfig {
  readonly version: 1;
  readonly provider?: IProviderProfile;
}

const CONFIG_FILE = 'config.json';
const EMPTY: IPersonalAgentConfig = { version: 1 };

export function loadConfig(stateDir: string): IPersonalAgentConfig {
  const path = join(stateDir, CONFIG_FILE);
  if (!existsSync(path)) return EMPTY;
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isConfig(parsed)) throw new Error(`${path} is not a personal agent configuration`);
  return parsed;
}

/** Write atomically and owner-only: a crash leaves the old file or the new one. */
export function saveConfig(stateDir: string, config: IPersonalAgentConfig): void {
  ensureStateDir(stateDir);
  const path = join(stateDir, CONFIG_FILE);
  const temporary = `${path}.${process.pid}.tmp`;
  rmSync(temporary, { force: true });
  writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

function isConfig(value: unknown): value is IPersonalAgentConfig {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record['version'] !== 1) return false;
  const provider = record['provider'];
  if (provider === undefined) return true;
  if (typeof provider !== 'object' || provider === null) return false;
  const profile = provider as Record<string, unknown>;
  return (
    typeof profile['type'] === 'string' &&
    typeof profile['model'] === 'string' &&
    (profile['baseURL'] === undefined || typeof profile['baseURL'] === 'string') &&
    (profile['apiKeyEnv'] === undefined || typeof profile['apiKeyEnv'] === 'string') &&
    (profile['options'] === undefined || isRecord(profile['options']))
  );
}

function isRecord(value: unknown): value is Record<string, TUniversalValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
