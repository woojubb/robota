/** User-only pairing to Desk. This grants no local MCP tool or executable authority. */
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ensureGuardedDirectory } from '@robota-sdk/agent-remote-pairing/local';
import { assertWindowsPrivatePath, createWindowsPrivateDirectory } from '@robota-sdk/agent-local-host';

import { promptHiddenLine } from '../startup/hidden-prompt.js';

import type { ICliRuntimeContext } from '../product/runtime-context.js';

const DEFAULT_ORIGIN = 'https://desk.robota.io';
const PAIR_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 4096;
const CODE = /^([A-Za-z0-9_-]{1,64})\.[A-Za-z0-9_-]{43}$/u;
const ID = /^[A-Za-z0-9_-]{1,64}$/u;
const NAME = /^[^\p{Cc}\p{Cf}]{1,80}$/u;

interface IStoredPairing {
  origin: string;
  id: string;
  token: string;
}

export interface IDeskPairDeps {
  fetchImpl?: typeof globalThis.fetch;
  prompt?: () => Promise<string>;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

function parse(args: readonly string[]): { origin: string; name: string } | undefined {
  let origin = DEFAULT_ORIGIN;
  let name = 'Local companion';
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (value === undefined) return undefined;
    if (args[i] === '--url' && origin === DEFAULT_ORIGIN) origin = value;
    else if (args[i] === '--name' && name === 'Local companion') name = value;
    else return undefined;
  }
  let url: URL;
  try { url = new URL(origin); } catch { return undefined; }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname !== '/' || url.port || !url.hostname.includes('.') ||
      !NAME.test(name) || name.trim() !== name) return undefined;
  return { origin: url.origin, name };
}

export function deskCompanionDirectory(root: string): string {
  const path = join(root, 'desk-companion');
  if (process.platform === 'win32') {
    createWindowsPrivateDirectory(path);
    assertWindowsPrivatePath(path, true);
  } else {
    const admission = ensureGuardedDirectory(path, { expectedUid: process.getuid?.() ?? 0 });
    if (!admission.admitted) throw new Error('The local pairing directory is not private.');
  }
  return path;
}

function pairedFile(root: string): string {
  return join(deskCompanionDirectory(root), 'pairing.json');
}

function alreadyPaired(path: string): boolean {
  if (!existsSync(path)) return false;
  const stat = lstatSync(path);
  if (!stat.isFile() || (process.platform !== 'win32' &&
      (stat.uid !== (process.getuid?.() ?? 0) || (stat.mode & 0o077) !== 0)))
    throw new Error('The local pairing file is not private.');
  if (process.platform === 'win32') assertWindowsPrivatePath(path, false);
  return true;
}

const UNCERTAIN_PAIRING =
  'Desk may have paired this computer. Inspect paired computers in Desk Settings, ' +
  'revoke the matching device, then generate a new code and retry.\n';

async function answer(response: Response): Promise<Record<string, unknown> | undefined> {
  if (Number(response.headers.get('content-length') ?? 0) > MAX_RESPONSE_BYTES) return undefined;
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) return undefined;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const body = new TextDecoder().decode(Buffer.concat(chunks));
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

export async function runDeskPairCommand(
  args: readonly string[],
  runtime: ICliRuntimeContext,
  deps: IDeskPairDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((value: string) => process.stdout.write(value));
  const stderr = deps.stderr ?? ((value: string) => process.stderr.write(value));
  const input = parse(args);
  if (!input) {
    stderr(`Usage: ${runtime.config.identity.cliName} desk pair [--url <https-origin>] [--name <device-name>]\n`);
    return 1;
  }
  let claimMayHaveSucceeded = false;
  try {
    const file = pairedFile(runtime.layout.userRoot);
    if (alreadyPaired(file)) {
      stderr('This CLI already has a Desk pairing. Revoke it in Desk before pairing again.\n');
      return 1;
    }
    const code = await (deps.prompt ?? (() => promptHiddenLine(
      `Paste the one-use code from ${input.origin}/app/settings: `,
      undefined,
      { requireTty: true, maxLength: 128 },
    )))();
    const person = CODE.exec(code)?.[1];
    if (!person) {
      stderr('The pairing code format is invalid.\n');
      return 1;
    }
    const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    claimMayHaveSucceeded = true;
    const response = await fetchImpl(`${input.origin}/api/companion/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, name: input.name }),
      redirect: 'manual',
      signal: AbortSignal.timeout(PAIR_TIMEOUT_MS),
    });
    const body = await answer(response);
    if (!response.ok) {
      stderr('Desk did not accept the pairing code. Generate a new code in Settings.\n');
      return 1;
    }
    if (!body || typeof body['id'] !== 'string' || !ID.test(body['id']) ||
        typeof body['token'] !== 'string' || CODE.exec(body['token'])?.[1] !== person) {
      stderr(UNCERTAIN_PAIRING);
      return 1;
    }
    const token = body['token'];
    const verified = await fetchImpl(`${input.origin}/api/companion/verify`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{}',
      redirect: 'manual',
      signal: AbortSignal.timeout(PAIR_TIMEOUT_MS),
    });
    await verified.body?.cancel().catch(() => undefined);
    if (!verified.ok) {
      stderr(UNCERTAIN_PAIRING);
      return 1;
    }
    const saved: IStoredPairing = { origin: input.origin, id: body['id'], token };
    writeFileSync(file, JSON.stringify(saved), { flag: 'wx', mode: 0o600 });
    if (process.platform === 'win32') {
      try { assertWindowsPrivatePath(file, false); }
      catch (error) {
        unlinkSync(file);
        throw error;
      }
    }
    stdout('This computer is paired with Desk. No external service is connected yet.\n');
    return 0;
  } catch {
    stderr(claimMayHaveSucceeded
      ? UNCERTAIN_PAIRING
      : 'Desk pairing could not finish. Check the network and local private storage.\n');
    return 1;
  }
}

/** A bounded internal read for the companion's later polling command. */
export function readDeskPairing(runtime: ICliRuntimeContext): IStoredPairing | undefined {
  const file = pairedFile(runtime.layout.userRoot);
  if (!alreadyPaired(file)) return undefined;
  const stat = lstatSync(file);
  if (stat.size > MAX_RESPONSE_BYTES) throw new Error('The local pairing file is invalid.');
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let raw: string;
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.ino !== stat.ino || opened.size > MAX_RESPONSE_BYTES)
      throw new Error('The local pairing file is invalid.');
    raw = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  const saved: unknown = JSON.parse(raw);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved))
    throw new Error('The local pairing file is invalid.');
  const value = saved as Partial<IStoredPairing>;
  if (typeof value.origin !== 'string' || parse(['--url', value.origin])?.origin !== value.origin ||
      typeof value.id !== 'string' || !ID.test(value.id) ||
      typeof value.token !== 'string' || !CODE.test(value.token))
    throw new Error('The local pairing file is invalid.');
  return value as IStoredPairing;
}

/** The person can erase this computer's token after revoking it on the Desk page. */
export function runDeskForgetCommand(args: readonly string[], runtime: ICliRuntimeContext): number {
  if (args.length > 0) {
    process.stderr.write(`Usage: ${runtime.config.identity.cliName} desk forget\n`);
    return 1;
  }
  try {
    const file = pairedFile(runtime.layout.userRoot);
    if (alreadyPaired(file)) unlinkSync(file);
    process.stdout.write('The local Desk pairing token was removed. Revoke this computer in Desk Settings if it is still listed there.\n');
    return 0;
  } catch {
    process.stderr.write('The local Desk pairing token could not be removed.\n');
    return 1;
  }
}
