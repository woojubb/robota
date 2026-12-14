import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import installLock from '../native-runtime/package-lock.json' with { type: 'json' };
import installManifest from '../native-runtime/install-manifest.json' with { type: 'json' };

import {
  nativePlatformKey,
  PINNED_NATIVE_RUNTIME,
  resolvePinnedExecutable,
  type IVerifiedExecutable,
} from './native-executable.js';
import { refusal } from './refusal.js';

import type { IToolServerModule, TNativeQuery } from './native-sdk.js';

/** An entry's own words for how to fix a refusal; the library states only the fact. */
export interface IRefusalHints {
  /** How to name an install root when none is configured. */
  readonly missingRoot?: string;
  /** How to install the runtime into `root`. */
  readonly notInstalled?: (root: string) => string;
}

/** The command that installs the pinned native runtime into an owner-local root. */
export const INSTALL_COMMAND =
  'pnpm --filter @robota-sdk/agent-provider-native-runtime install-native-runtime -- --root <dir>';

/** The committed manifest and lockfile an install root is created from and checked against. */
export const INSTALL_MANIFEST: unknown = installManifest;
export const INSTALL_LOCK: unknown = installLock;

/**
 * The one module the provider imports from the root. It re-exports the SDK slice, so every bare
 * import inside it resolves against the root's own dependencies and never against the workspace.
 */
export const BRIDGE_SOURCE = [
  '// Written by the install script; the provider imports only this file from the root.',
  "export { query } from '@anthropic-ai/claude-agent-sdk';",
  "export { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';",
  "export { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';",
  '',
].join('\n');
export const BRIDGE_FILE = 'bridge.mjs';

/** What a verified install root provides: the executable and the SDK slice the provider calls. */
export interface INativeRuntime {
  readonly root: string;
  readonly executable: IVerifiedExecutable;
  readonly query: TNativeQuery;
  readonly toolServer: IToolServerModule;
}

interface ILockEntry {
  readonly version?: unknown;
  readonly integrity?: unknown;
}

/** The installed packages whose recorded integrity must equal the committed lockfile. */
function pinnedPackages(platform: string): readonly string[] {
  const sdk = PINNED_NATIVE_RUNTIME.sdkPackage;
  return [sdk, `${sdk}-${platform}`, '@anthropic-ai/sdk', '@modelcontextprotocol/sdk', 'zod'];
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function lockEntry(lock: unknown, name: string): ILockEntry | undefined {
  const packages = (lock as { packages?: Record<string, ILockEntry> } | null)?.packages;
  return packages?.[`node_modules/${name}`];
}

/**
 * Code from the root runs inside the host process, so the root must belong to this user and be
 * writable by nobody else.
 */
export function assertOwnerOnlyDirectory(provider: string, root: string): void {
  const stat = statSync(root);
  if (!stat.isDirectory()) throw refusal(provider, `${root} is not a directory`);
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid())
    throw refusal(provider, `${root} belongs to another user`);
  if ((stat.mode & 0o022) !== 0) throw refusal(provider, `${root} is writable by other users`);
}

function withHint(fact: string, hint: string | undefined): string {
  return hint === undefined ? fact : `${fact}; ${hint}`;
}

function notInstalled(
  provider: string,
  root: string,
  reason: string,
  hints?: IRefusalHints,
): Error {
  return refusal(
    provider,
    withHint(`the native runtime root ${root} ${reason}`, hints?.notInstalled?.(root)),
  );
}

/**
 * Check that `root` was installed from this package's committed manifest and lockfile: the same
 * manifest, lockfile and bridge, and the installed record of each pinned package carrying the
 * committed version and registry integrity. Returns the root's real path.
 */
export function verifyInstallRoot(provider: string, root: string, hints?: IRefusalHints): string {
  if (!isAbsolute(root)) throw notInstalled(provider, root, 'is not an absolute path', hints);
  let real: string;
  try {
    real = realpathSync(root);
  } catch {
    throw notInstalled(provider, root, 'does not exist', hints);
  }
  assertOwnerOnlyDirectory(provider, real);
  try {
    if (JSON.stringify(readJson(join(real, 'package.json'))) !== JSON.stringify(installManifest))
      throw new Error('holds a different manifest');
    if (JSON.stringify(readJson(join(real, 'package-lock.json'))) !== JSON.stringify(installLock))
      throw new Error('holds a different lockfile');
    if (readFileSync(join(real, BRIDGE_FILE), 'utf8') !== BRIDGE_SOURCE)
      throw new Error('holds a different bridge module');
    const installed = readJson(join(real, 'node_modules', '.package-lock.json'));
    for (const name of pinnedPackages(nativePlatformKey())) {
      const expected = lockEntry(installLock, name);
      const actual = lockEntry(installed, name);
      if (
        expected === undefined ||
        actual === undefined ||
        actual.version !== expected.version ||
        actual.integrity !== expected.integrity
      )
        throw new Error(`does not hold the pinned ${name}`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw notInstalled(provider, root, /ENOENT/u.test(reason) ? 'is not installed' : reason, hints);
  }
  return real;
}

const loaded = new Map<string, Promise<INativeRuntime>>();

/**
 * Verify the install root, verify its executable against the pinned checksum and load the SDK
 * slice from it. The result is cached per root for the process.
 */
export function loadNativeRuntime(
  provider: string,
  root: string | undefined,
  hints?: IRefusalHints,
): Promise<INativeRuntime> {
  if (root === undefined || root.length === 0)
    return Promise.reject(
      refusal(provider, withHint('no native runtime root is configured', hints?.missingRoot)),
    );
  const cached = loaded.get(root);
  if (cached) return cached;
  const pending = load(provider, root, hints);
  loaded.set(root, pending);
  pending.catch(() => loaded.delete(root));
  return pending;
}

async function load(
  provider: string,
  root: string,
  hints?: IRefusalHints,
): Promise<INativeRuntime> {
  const real = verifyInstallRoot(provider, root, hints);
  const executable = await resolvePinnedExecutable(provider, real);
  let module: Record<string, unknown>;
  try {
    // eslint-disable-next-line no-restricted-syntax -- the SDK lives outside the workspace by design and exists only on the owner's machine.
    module = (await import(pathToFileURL(join(real, BRIDGE_FILE)).href)) as Record<string, unknown>;
  } catch (error) {
    throw notInstalled(provider, root, `cannot be loaded (${(error as Error).message})`, hints);
  }
  const { query, McpServer, CallToolRequestSchema, ListToolsRequestSchema } = module;
  if (
    typeof query !== 'function' ||
    typeof McpServer !== 'function' ||
    typeof CallToolRequestSchema !== 'object' ||
    typeof ListToolsRequestSchema !== 'object'
  )
    throw notInstalled(provider, root, 'does not export the expected SDK slice');
  return {
    root: real,
    executable,
    query: query as TNativeQuery,
    toolServer: {
      McpServer: McpServer as IToolServerModule['McpServer'],
      CallToolRequestSchema,
      ListToolsRequestSchema,
    },
  };
}
