/** Owner-authored local execution authority. Neither commands nor credentials leave this file. */
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { assertWindowsPrivatePath } from '@robota-sdk/agent-local-host';

import { deskCompanionDirectory } from './desk-pair-command.js';

const MAX_MANIFEST_BYTES = 64 * 1024;
const ALIAS = /^[a-z][a-z0-9-]{0,31}$/u;
const TOOL = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/u;
const ENVIRONMENT_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const EXECUTION_ENVIRONMENT = /^(?:NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|LD_.*|DYLD_.*|PYTHONPATH|PYTHONHOME|RUBYOPT|PERL5OPT|BASH_ENV|ENV)$/iu;
const NAME = /^[^\p{Cc}\p{Cf}]{1,80}$/u;

export interface IDeskLocalService {
  readonly alias: string;
  readonly displayName: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly root: string;
  readonly cwd: string;
  /** Names only. Values are taken from this computer's environment at runtime. */
  readonly environment: readonly string[];
  readonly readOnlyTools: readonly string[];
  readonly manifestDigest: string;
}

export interface IDeskLocalManifest {
  readonly services: readonly IDeskLocalService[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function listOfStrings(value: unknown, maximum: number, pattern?: RegExp): string[] | undefined {
  if (!Array.isArray(value) || value.length > maximum ||
      value.some((item) => typeof item !== 'string' || item.length === 0 ||
        item.length > 4096 || item.includes('\0') || (pattern !== undefined && !pattern.test(item))))
    return undefined;
  return value as string[];
}

function serviceOf(value: unknown): IDeskLocalService | undefined {
  if (!record(value) || !onlyKeys(value, [
    'alias', 'displayName', 'command', 'args', 'root', 'cwd', 'environment', 'readOnlyTools',
  ])) return undefined;
  const { alias, displayName, command, root, cwd } = value;
  const args = listOfStrings(value['args'], 64);
  const environment = listOfStrings(value['environment'], 32, ENVIRONMENT_KEY);
  const readOnlyTools = listOfStrings(value['readOnlyTools'], 16, TOOL);
  if (typeof alias !== 'string' || !ALIAS.test(alias) ||
      typeof displayName !== 'string' || !NAME.test(displayName) ||
      displayName.trim() !== displayName ||
      typeof command !== 'string' || !isAbsolute(command) || command.length > 4096 ||
      typeof root !== 'string' || !isAbsolute(root) || root.length > 4096 ||
      typeof cwd !== 'string' || !isAbsolute(cwd) || cwd.length > 4096 ||
      args === undefined || environment === undefined || readOnlyTools === undefined ||
      readOnlyTools.length === 0 ||
      new Set(environment).size !== environment.length ||
      new Set(readOnlyTools).size !== readOnlyTools.length ||
      environment.some((key) => EXECUTION_ENVIRONMENT.test(key))) return undefined;
  const canonical = {
    kind: 'desk-local-service-v1', alias, displayName, command, args, root, cwd,
    environment: [...environment].sort(), readOnlyTools: [...readOnlyTools].sort(),
  };
  return { ...canonical, manifestDigest: createHash('sha256')
    .update(JSON.stringify(canonical)).digest('hex') };
}

/** The one manifest path is inside the same owner-only directory as the pairing credential. */
export function deskManifestPath(userRoot: string): string {
  return join(deskCompanionDirectory(userRoot), 'manifest.json');
}

export function readDeskManifest(userRoot: string): IDeskLocalManifest {
  const file = deskManifestPath(userRoot);
  let raw: string;
  try {
    const before = lstatSync(file);
    if (!before.isFile() || before.size > MAX_MANIFEST_BYTES ||
        (process.platform !== 'win32' &&
          (before.uid !== (process.getuid?.() ?? 0) || (before.mode & 0o077) !== 0)))
      throw new Error('unsafe manifest');
    if (process.platform === 'win32') assertWindowsPrivatePath(file, false);
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.ino !== before.ino || opened.size > MAX_MANIFEST_BYTES)
        throw new Error('changed manifest');
      raw = readFileSync(fd, 'utf8');
    } finally { closeSync(fd); }
  } catch {
    throw new Error('The Desk companion manifest is missing or is not private.');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error('The Desk companion manifest is invalid.'); }
  if (!record(parsed) || !onlyKeys(parsed, ['version', 'services']) ||
      parsed['version'] !== 1 || !Array.isArray(parsed['services']) ||
      parsed['services'].length < 1 || parsed['services'].length > 8)
    throw new Error('The Desk companion manifest is invalid.');
  const services = parsed['services'].map(serviceOf);
  if (services.some((service) => service === undefined) ||
      new Set(services.map((service) => service?.alias)).size !== services.length)
    throw new Error('The Desk companion manifest is invalid.');
  return { services: services as IDeskLocalService[] };
}
