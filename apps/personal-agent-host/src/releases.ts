import { readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { HostError } from './errors.js';
import { ensurePrivateDir, isNotFound, writeFileAtomic } from './fs-util.js';

const IDENTIFIER = /^[a-z][a-z0-9-]{0,47}@[a-z0-9][a-z0-9.-]{0,63}$/u;
const SCHEMA = /^[a-z][a-z0-9.-]{0,63}$/u;
const DIGEST = /^sha256:[a-f0-9]{64}$/u;
export const PROJECT_BINDING = /^[a-f0-9]{64}$/u;
export const PROJECT_ID = /^[a-z][a-z0-9-]{0,62}$/u;
export type AgentContract = 'basic-v1' | 'personal-v1';

export interface IAgentRelease {
  id: string;
  contract: AgentContract;
  stateSchema: string;
  imageId: string;
  recipe?: Record<string, unknown>;
}

export interface IInstalledRelease {
  current: IAgentRelease;
  revision: string;
  previous?: IAgentRelease;
  adopted?: true;
  lastChange?: { revision: string; action: 'set' | 'rollback' };
}

const fail = (): never => {
  throw new HostError('config-invalid', 'Invalid agent release definition');
};

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

/** Only declarative, non-credential fields may enter the durable catalog and account store. */
function validRecipe(value: unknown): value is Record<string, unknown> {
  if (
    !fields(value, ['instructions', 'knowledge', 'connectors']) ||
    Buffer.byteLength(JSON.stringify(value)) > 65536
  )
    return false;
  if (value.instructions !== undefined && !boundedText(value.instructions, 16384)) return false;
  if (
    value.knowledge !== undefined &&
    (!Array.isArray(value.knowledge) ||
      value.knowledge.length > 64 ||
      !value.knowledge.every(
        (item) =>
          fields(item, ['title', 'text']) &&
          boundedText(item.title, 256) &&
          boundedText(item.text, 16384),
      ))
  )
    return false;
  if (value.connectors === undefined) return true;
  if (!Array.isArray(value.connectors) || value.connectors.length > 8) return false;
  const seen = new Set<string>();
  for (const connector of value.connectors) {
    if (
      !fields(connector, ['id', 'url', 'tools']) ||
      !boundedText(connector.id, 31) ||
      !/^[a-z][a-z0-9-]{0,30}$/u.test(connector.id) ||
      seen.has(connector.id) ||
      !boundedText(connector.url, 2048) ||
      !Array.isArray(connector.tools) ||
      connector.tools.length < 1 ||
      connector.tools.length > 8 ||
      new Set(connector.tools).size !== connector.tools.length ||
      !connector.tools.every(
        (tool) => typeof tool === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/u.test(tool),
      )
    )
      return false;
    if (!URL.canParse(connector.url)) return false;
    const url = new URL(connector.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search)
      return false;
    seen.add(connector.id);
  }
  return true;
}

export function parseRelease(input: unknown): IAgentRelease {
  if (input === null || Array.isArray(input) || typeof input !== 'object') return fail();
  const entry = input as Record<string, unknown>;
  const { id, contract, stateSchema, imageId, recipe } = entry;
  if (
    Object.keys(entry).some(
      (key) => !['id', 'contract', 'stateSchema', 'imageId', 'recipe'].includes(key),
    ) ||
    typeof id !== 'string' ||
    !IDENTIFIER.test(id) ||
    (contract !== 'basic-v1' && contract !== 'personal-v1') ||
    typeof stateSchema !== 'string' ||
    !SCHEMA.test(stateSchema) ||
    typeof imageId !== 'string' ||
    !DIGEST.test(imageId)
  )
    return fail();
  if (recipe !== undefined && (contract !== 'basic-v1' || !validRecipe(recipe))) return fail();
  return {
    id,
    contract,
    stateSchema,
    imageId,
    ...(recipe !== undefined && { recipe: recipe as Record<string, unknown> }),
  };
}

export function readReleaseCatalog(path: string): IAgentRelease[] {
  if (!isAbsolute(path))
    throw new HostError('config-invalid', 'The release catalog path must be absolute');
  try {
    const file = statSync(path);
    if (!file.isFile() || file.size > 4 * 1024 * 1024) return fail();
    const json = JSON.parse(readFileSync(path, 'utf8')) as {
      version?: unknown;
      releases?: unknown;
    };
    if (json?.version !== 1 || !Array.isArray(json.releases) || json.releases.length > 256)
      return fail();
    const releases = json.releases.map(parseRelease);
    if (releases.some((entry) => entry.id.startsWith('proj-'))) return fail();
    if (new Set(releases.map((entry) => entry.id)).size !== releases.length) return fail();
    return releases;
  } catch {
    throw new HostError(
      'config-invalid',
      'Cannot load the release catalog: check its path, schema and unique release IDs',
    );
  }
}

/** Retains the first definition even when a release leaves the catalog or its final account is deleted. Called under the host's command lock. */
export async function pinDefinition(dir: string, entry: IAgentRelease): Promise<void> {
  const catalog = join(dir, 'release-definitions');
  await ensurePrivateDir(catalog);
  const file = join(catalog, entry.id + '.json');
  try {
    const pinned: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!isDeepStrictEqual(pinned, entry))
      throw new HostError(
        'conflict',
        'A published release definition is immutable; publish a new version',
      );
  } catch (error) {
    if (!isNotFound(error)) throw error;
    await writeFileAtomic(file, JSON.stringify(entry) + '\n');
  }
}

export function sameLineage(a: IAgentRelease, b: IAgentRelease): boolean {
  return (
    a.id.split('@')[0] === b.id.split('@')[0] &&
    a.contract === b.contract &&
    a.stateSchema === b.stateSchema
  );
}
