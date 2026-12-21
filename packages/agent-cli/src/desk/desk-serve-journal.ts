/** Local one-shot claim journal. A lost completion reply resends the same result, never the call. */
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, openSync,
  readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { ensureGuardedDirectory } from '@robota-sdk/agent-remote-pairing/local';
import { assertWindowsPrivatePath, createWindowsPrivateDirectory } from '@robota-sdk/agent-local-host';

import { deskCompanionDirectory } from './desk-pair-command.js';

const ID = /^[A-Za-z0-9_-]{1,64}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const MAX_BYTES = 20 * 1024;

export interface IDeskClaim {
  readonly id: string;
  readonly attemptId: string;
  readonly manifestDigest: string;
  /** Opaque fingerprint of the exact paired origin, device and bearer; never the bearer itself. */
  readonly pairingIdentity: string;
}

export type TDeskJobReceipt = IDeskClaim & (
  | { readonly state: 'attempted' }
  | { readonly state: 'result'; readonly output: string; readonly isError: boolean }
  | { readonly state: 'acknowledged' }
  | { readonly state: 'retired' }
);

export function deskPairingIdentity(pairing: {
  readonly origin: string; readonly id: string; readonly token: string;
}): string {
  return createHash('sha256').update(JSON.stringify([
    pairing.origin, pairing.id, pairing.token,
  ])).digest('hex');
}

function identityOf(claim: IDeskClaim): IDeskClaim {
  return {
    id: claim.id, attemptId: claim.attemptId,
    manifestDigest: claim.manifestDigest, pairingIdentity: claim.pairingIdentity,
  };
}

function directory(userRoot: string): string {
  const path = join(deskCompanionDirectory(userRoot), 'jobs');
  if (process.platform === 'win32') {
    createWindowsPrivateDirectory(path);
    assertWindowsPrivatePath(path, true);
  } else {
    const admission = ensureGuardedDirectory(path, { expectedUid: process.getuid?.() ?? 0 });
    if (!admission.admitted) throw new Error('The Desk companion job directory is not private.');
  }
  return path;
}

function pathFor(userRoot: string, id: string): string {
  if (!ID.test(id)) throw new Error('Invalid Desk companion job identity.');
  return join(directory(userRoot), `${id}.json`);
}

function syncDirectory(path: string): void {
  if (process.platform === 'win32') return;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY);
    fsyncSync(fd);
  } finally { if (fd !== undefined) closeSync(fd); }
}

function writeNew(path: string, value: TDeskJobReceipt): void {
  const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    writeFileSync(fd, JSON.stringify(value));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  if (process.platform === 'win32') assertWindowsPrivatePath(path, false);
}

function read(path: string): TDeskJobReceipt {
  const before = lstatSync(path);
  if (!before.isFile() || before.size > MAX_BYTES ||
      (process.platform !== 'win32' &&
        (before.uid !== (process.getuid?.() ?? 0) || (before.mode & 0o077) !== 0)))
    throw new Error('The Desk companion job receipt is not private.');
  if (process.platform === 'win32') assertWindowsPrivatePath(path, false);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let value: unknown;
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.ino !== before.ino || opened.size > MAX_BYTES)
      throw new Error('The Desk companion job receipt changed.');
    value = JSON.parse(readFileSync(fd, 'utf8'));
  } finally { closeSync(fd); }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('The Desk companion job receipt is invalid.');
  const row = value as Partial<TDeskJobReceipt>;
  if (typeof row.id !== 'string' || !ID.test(row.id) ||
      typeof row.attemptId !== 'string' || !ID.test(row.attemptId) ||
      typeof row.manifestDigest !== 'string' || !DIGEST.test(row.manifestDigest) ||
      typeof row.pairingIdentity !== 'string' || !DIGEST.test(row.pairingIdentity) ||
      (row.state !== 'attempted' && row.state !== 'result' &&
        row.state !== 'acknowledged' && row.state !== 'retired') ||
      (row.state === 'result' &&
        (typeof row.output !== 'string' || Buffer.byteLength(row.output, 'utf8') > 16 * 1024 ||
          typeof row.isError !== 'boolean')))
    throw new Error('The Desk companion job receipt is invalid.');
  return row as TDeskJobReceipt;
}

export function readDeskJob(userRoot: string, id: string): TDeskJobReceipt | undefined {
  const path = pathFor(userRoot, id);
  return existsSync(path) ? read(path) : undefined;
}

/** Returns false if another process already saw this job; its effect must not run twice. */
export function recordDeskClaim(userRoot: string, claim: IDeskClaim): boolean {
  if (!ID.test(claim.id) || !ID.test(claim.attemptId) || !DIGEST.test(claim.manifestDigest) ||
      !DIGEST.test(claim.pairingIdentity))
    throw new Error('Invalid Desk companion job identity.');
  const path = pathFor(userRoot, claim.id);
  try {
    writeNew(path, { ...identityOf(claim), state: 'attempted' });
    syncDirectory(directory(userRoot));
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')
      return false;
    throw error;
  }
}

export function recordDeskResult(
  userRoot: string, claim: IDeskClaim, result: { output: string; isError: boolean },
): TDeskJobReceipt {
  if (Buffer.byteLength(result.output, 'utf8') > 16 * 1024)
    throw new Error('The Desk companion result is too large.');
  const current = readDeskJob(userRoot, claim.id);
  if (!current || current.attemptId !== claim.attemptId ||
      current.manifestDigest !== claim.manifestDigest ||
      current.pairingIdentity !== claim.pairingIdentity)
    throw new Error('The Desk companion claim changed.');
  if (current.state === 'result') {
    if (current.output !== result.output || current.isError !== result.isError)
      throw new Error('The Desk companion result changed.');
    return current;
  }
  if (current.state !== 'attempted')
    throw new Error('The Desk companion result was already acknowledged.');
  const updated: TDeskJobReceipt = { ...identityOf(claim), state: 'result', ...result };
  replace(userRoot, claim.id, updated);
  return updated;
}

function replace(userRoot: string, id: string, updated: TDeskJobReceipt): void {
  const dir = directory(userRoot);
  const temporary = join(dir, `.result-${randomBytes(8).toString('hex')}`);
  writeNew(temporary, updated);
  try {
    renameSync(temporary, pathFor(userRoot, id));
    syncDirectory(dir);
  } catch (error) {
    if (existsSync(temporary)) unlinkSync(temporary);
    throw error;
  }
}

export function pendingDeskResults(userRoot: string): readonly TDeskJobReceipt[] {
  const dir = directory(userRoot);
  return readdirSync(dir).filter((name) => ID.test(name.slice(0, -5)) && name.endsWith('.json'))
    .map((name) => read(join(dir, name)))
    .filter((row) => row.state === 'result');
}

export function acknowledgeDeskResult(userRoot: string, claim: IDeskClaim): void {
  const current = readDeskJob(userRoot, claim.id);
  if (!current || current.state !== 'result' || current.attemptId !== claim.attemptId ||
      current.pairingIdentity !== claim.pairingIdentity)
    throw new Error('The Desk companion result changed.');
  replace(userRoot, claim.id, { ...identityOf(claim), state: 'acknowledged' });
}

/** Retain the one-shot identity while erasing output a revoked or expired job cannot accept. */
export function retireDeskResult(userRoot: string, claim: IDeskClaim): void {
  const current = readDeskJob(userRoot, claim.id);
  if (!current || current.attemptId !== claim.attemptId ||
      current.pairingIdentity !== claim.pairingIdentity ||
      current.manifestDigest !== claim.manifestDigest)
    throw new Error('The Desk companion result changed.');
  if (current.state === 'retired') return;
  if (current.state !== 'result') throw new Error('The Desk companion result is not pending.');
  replace(userRoot, claim.id, { ...identityOf(claim), state: 'retired' });
}
