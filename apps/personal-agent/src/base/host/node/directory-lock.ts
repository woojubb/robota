import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  classifyProcessOwner,
  parseProcessOwnerRecord,
  readCurrentProcessIdentity,
} from '@robota-sdk/agent-core/node';

import type { IProcessIdentity } from '@robota-sdk/agent-core/node';

import type { TRefuse } from '../../kernel/refused.js';

interface IGuard {
  readonly owner: IProcessIdentity;
  readonly token: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The guard's record: the owner as every process record names it, and the token of this one guard. */
function guardAt(path: string): IGuard | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(join(path, 'owner.json'), 'utf8'));
    const owner = parseProcessOwnerRecord(value);
    if (owner === undefined) return undefined;
    const { token } = value as { token?: unknown };
    return typeof token === 'string' && UUID.test(token) ? { owner, token } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True only when the guard's owner provably runs no more: it ran on this machine in an earlier boot, or
 * in this process table and is gone from it. An owner that cannot be judged from here counts as running.
 */
export function ownerHasExited(path: string): boolean {
  const guard = guardAt(path);
  return guard !== undefined && classifyProcessOwner(guard.owner) === 'gone';
}

function removeOwned(path: string, token: string, refuse: TRefuse): void {
  if (guardAt(path)?.token !== token) throw refuse('The settings lock changed');
  const retired = `${path}.${randomUUID()}.retired`;
  renameSync(path, retired);
  try {
    rmSync(join(retired, 'owner.json'), { force: true });
    rmdirSync(retired);
  } catch {
    // The fixed lock path is already released; preserve unexpected retired contents.
  }
}

/** Remove an owned marker after its operation has completed or its owner has been proved dead. */
export function removeDirectoryGuard(path: string, refuse: TRefuse): void {
  const guard = guardAt(path);
  if (guard === undefined) throw refuse('The settings marker cannot be read');
  removeOwned(path, guard.token, refuse);
}

function acquireFresh(path: string, refuse: TRefuse): { release(): void } | undefined {
  const token = randomUUID();
  const candidate = `${path}.${token}.candidate`;
  try {
    mkdirSync(candidate, { mode: 0o700 });
    const record = { ...readCurrentProcessIdentity(), token };
    writeFileSync(join(candidate, 'owner.json'), `${JSON.stringify(record)}\n`, {
      mode: 0o600,
      flag: 'wx',
    });
    // The destination is always non-empty, so rename cannot replace an existing guard.
    renameSync(candidate, path);
  } catch (error) {
    try {
      rmSync(join(candidate, 'owner.json'), { force: true });
      rmdirSync(candidate);
    } catch {
      /* Preserve unexpected candidate contents. */
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || code === 'ENOTEMPTY') return undefined;
    throw refuse('The settings lock cannot be created');
  }
  return { release: () => removeOwned(path, token, refuse) };
}

/** Acquire an atomic directory guard. One whose owner is not provably gone is never stolen. */
export function tryDirectoryLock(path: string, refuse: TRefuse): { release(): void } | undefined {
  const acquired = acquireFresh(path, refuse);
  if (acquired !== undefined) return acquired;
  const standing = guardAt(path);
  if (standing === undefined || classifyProcessOwner(standing.owner) !== 'gone') return undefined;
  try {
    // Keep the non-empty tombstone: a second delayed recovery for this owner cannot replace it
    // with a new live guard after the fixed path is acquired again.
    renameSync(path, `${path}.${standing.token}.stale`);
  } catch {
    // A competing recovery leaves the guard closed.
  }
  return undefined;
}
