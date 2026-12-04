import { createHash, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { PROVIDER_REVISION, type KeySource } from '../accounts/types.js';
import { validateApiKey, validateProvider } from '../accounts/validate.js';
import { HostError } from '../errors.js';
import { isNotFound } from '../fs-util.js';
import type { IProviderInfo } from '../runtime/port.js';

export const PROJECTS_SETTING = 'ROBOTA_AGENT_PROJECTS_FILE';
export const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;

export interface IProject {
  creationMode?: 'operations';
  id: string;
  tokenHash: string;
  releases: string[];
  templates: string[];
  maxInstances: number;
  provider: IProviderInfo;
  keySource: KeySource;
  apiKeyFile?: string;
  apiKeyDirectory?: string;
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

function parseProject(value: unknown, version: number): IProject {
  const {
    id,
    tokenHash,
    releases,
    maxInstances,
    provider,
    keySource,
    apiKeyFile,
    apiKeyDirectory,
    creationMode,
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
    creationMode !== undefined &&
    (version !== 2 ||
      creationMode !== 'operations' ||
      keySource !== 'account' ||
      typeof apiKeyDirectory !== 'string')
  )
    invalid();
  const bindings = [apiKeyFile, apiKeyDirectory].filter((p) => p !== undefined);
  if (
    bindings.length !== (keySource === 'account' ? 1 : 0) ||
    bindings.some((path) => typeof path !== 'string' || !isAbsolute(path))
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
    ...(creationMode === 'operations' && { creationMode }),
    ...(typeof apiKeyFile === 'string' && { apiKeyFile }),
    ...(typeof apiKeyDirectory === 'string' && { apiKeyDirectory }),
  };
}

/** Reopen on each request so an atomic policy replacement also revokes removed project tokens. */
export async function readProjects(path: string): Promise<IProject[]> {
  const { version, projects } = fields(JSON.parse(await privateText(path, 256 * 1024)));
  if ((version !== 1 && version !== 2) || !Array.isArray(projects)) invalid();
  const entries = projects.map((project) => parseProject(project, version));
  if (
    new Set(entries.map((p) => p.id)).size !== entries.length ||
    new Set(entries.map((p) => p.tokenHash)).size !== entries.length
  )
    invalid();
  return entries;
}

export async function projectProviderKey(
  project: IProject,
  binding: string,
): Promise<string | undefined> {
  if (!DIGEST.test(binding)) invalid();
  const path = project.apiKeyDirectory
    ? join(project.apiKeyDirectory, binding + '.key')
    : project.apiKeyFile;
  if (!path) return undefined;
  try {
    return validateApiKey((await privateText(path, 8192)).trim());
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/** Files are installed by the trusted service broker with exclusive creation on the engine host. */
export async function creationProviderKey(
  project: IProject,
  binding: string,
  operationId: string,
  credentialVersion: string,
): Promise<string> {
  if (
    project.creationMode !== 'operations' ||
    !project.apiKeyDirectory ||
    !DIGEST.test(binding) ||
    !PROVIDER_REVISION.test(operationId) ||
    !PROVIDER_REVISION.test(credentialVersion)
  )
    invalid();
  try {
    const key = validateApiKey(
      (
        await privateText(
          join(project.apiKeyDirectory, `${binding}.${operationId}.${credentialVersion}.key`),
          8192,
        )
      ).trim(),
    );
    if (Buffer.byteLength(key) < 32)
      throw new HostError('conflict', 'The staged creation credential is unavailable');
    return key;
  } catch (error) {
    if (isNotFound(error))
      throw new HostError('conflict', 'The staged creation credential is unavailable');
    throw error;
  }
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
