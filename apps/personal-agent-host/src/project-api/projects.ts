import { createHash, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { KeySource } from '../accounts/types.js';
import { validateApiKey, validateProvider } from '../accounts/validate.js';
import { HostError } from '../errors.js';
import type { IProviderInfo } from '../runtime/port.js';

export const PROJECTS_SETTING = 'ROBOTA_AGENT_PROJECTS_FILE';
export const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;

interface IProject {
  id: string;
  tokenHash: string;
  releases: string[];
  templates: string[];
  maxInstances: number;
  provider: IProviderInfo;
  keySource: KeySource;
  apiKeyFile?: string;
}

function invalid(): never {
  throw new HostError('config-invalid', 'Invalid project configuration');
}

function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

async function privateText(path: string, maxBytes: number): Promise<string> {
  if (!isAbsolute(path)) invalid();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes || (stat.mode & 0o077) !== 0) invalid();
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}

function parseProject(value: unknown): IProject {
  const {
    id,
    tokenHash,
    releases,
    maxInstances,
    provider,
    keySource,
    apiKeyFile,
    templates = [],
  } = fields(value);
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,30}$/u.test(id)) invalid();
  if (
    !Array.isArray(templates) ||
    templates.some((t) => typeof t !== 'string' || t.startsWith('proj-'))
  )
    invalid();
  if (typeof tokenHash !== 'string' || !DIGEST.test(tokenHash)) invalid();
  if (
    !Array.isArray(releases) ||
    (!releases.length && !templates.length) ||
    releases.some((r) => typeof r !== 'string' || !r || r.startsWith('proj-'))
  )
    invalid();
  if (typeof maxInstances !== 'number' || !Number.isSafeInteger(maxInstances) || maxInstances < 1)
    invalid();
  if (keySource !== 'account' && keySource !== 'operator' && keySource !== 'none') invalid();
  if (
    keySource === 'account'
      ? typeof apiKeyFile !== 'string' || !isAbsolute(apiKeyFile)
      : apiKeyFile !== undefined
  )
    invalid();
  return {
    id,
    tokenHash,
    releases,
    templates,
    maxInstances,
    provider: validateProvider(provider),
    keySource,
    ...(typeof apiKeyFile === 'string' && { apiKeyFile }),
  };
}

/** Reopen on each request so an atomic policy replacement also revokes removed project tokens. */
export async function readProjects(path: string): Promise<IProject[]> {
  const { version, projects } = fields(JSON.parse(await privateText(path, 256 * 1024)));
  if (version !== 1 || !Array.isArray(projects)) invalid();
  const entries = projects.map(parseProject);
  if (
    new Set(entries.map((p) => p.id)).size !== entries.length ||
    new Set(entries.map((p) => p.tokenHash)).size !== entries.length
  )
    invalid();
  return entries;
}

export async function projectProviderKey(project: IProject): Promise<string | undefined> {
  return project.apiKeyFile === undefined
    ? undefined
    : validateApiKey((await privateText(project.apiKeyFile, 8192)).trim());
}

export function authenticate(entries: IProject[], authorization?: string): IProject | undefined {
  const match = /^Bearer ([A-Za-z0-9_-]{32,192})$/u.exec(authorization ?? '');
  if (!match) return undefined;
  const digest = createHash('sha256').update(match[1]).digest();
  return entries.find((p) => timingSafeEqual(Buffer.from(p.tokenHash, 'hex'), digest));
}

export function instanceBinding(project: string, space: string, agent: string): string {
  return createHash('sha256')
    .update(JSON.stringify([project, space, agent]))
    .digest('hex');
}
