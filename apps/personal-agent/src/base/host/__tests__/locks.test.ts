import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readCurrentProcessIdentity } from '@robota-sdk/agent-core/node';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RefusedError } from '../../kernel/refused.js';
import { tryDirectoryLock } from '../node/directory-lock.js';
import { createAgentPresence } from '../node/presence.js';
import { createStateFiles } from '../node/state-files.js';

class AskedForRefusal extends RefusedError {}
const refuse = (reason: string): RefusedError => new AskedForRefusal(reason);

const posix = process.platform !== 'win32';
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'locks-'));
});
afterEach(() => {
  chmodSync(root, 0o700);
  rmSync(root, { recursive: true, force: true });
});

describe('the locks of the host', () => {
  // The directory lock itself is not available on Windows: its own suites fail there before and after.
  it.skipIf(!posix)('hands a held lock to nobody else until it is released', () => {
    const path = join(root, '.held.lock');
    const first = tryDirectoryLock(path, refuse);
    expect(first).toBeDefined();
    expect(tryDirectoryLock(path, refuse)).toBeUndefined();
    first?.release();
    const again = tryDirectoryLock(path, refuse);
    expect(again).toBeDefined();
    again?.release();
  });

  it.skipIf(!posix || process.getuid?.() === 0)(
    'raises the error of whoever asks when the lock folder cannot be made, whichever feature that is',
    async () => {
      mkdirSync(join(root, 'closed'));
      chmodSync(join(root, 'closed'), 0o500);
      const path = join(root, 'closed', '.write.lock');
      expect(() => tryDirectoryLock(path, refuse)).toThrow(AskedForRefusal);
      const locked = createStateFiles(join(root, 'closed'), { tighten: false }).lock(
        '.write.lock',
        'The example',
        refuse,
      );
      await expect(locked(async () => 'never')).rejects.toBeInstanceOf(AskedForRefusal);
    },
  );
});

/** What an agent that ended without closing leaves: the guard, naming who held it. */
function leftBehind(path: string, owner: Record<string, unknown>): string {
  mkdirSync(path, { recursive: true });
  const record = { ...readCurrentProcessIdentity(), ...owner, token: randomUUID() };
  writeFileSync(join(path, 'owner.json'), JSON.stringify(record));
  return path;
}
/** The pid of a process that has ended. */
const endedPid = (): number => spawnSync(process.execPath, ['-e', '']).pid;

// A platform that names no boot cannot tell a restarted machine from a running one.
describe.skipIf(!posix)('what an agent that crashed left behind', () => {
  const presence = (name: string): string => join(root, '.agent-presence', name);

  it.each([
    ['in an earlier boot of this machine', () => ({ bootId: 'an-earlier-boot' })],
    ['in this boot, its process gone', () => ({ pid: endedPid() })],
    ['in this boot, its pid used again', () => ({ startTime: 'an-earlier-start' })],
  ])('is cleared when it ran %s', async (_where, owner) => {
    const lock = leftBehind(join(root, '.write.lock'), owner());
    expect(tryDirectoryLock(lock, refuse), 'a guard is set aside before it is taken').toBe(
      undefined,
    );
    expect(tryDirectoryLock(lock, refuse)).toBeDefined();

    leftBehind(presence(`${randomUUID()}.live`), owner());
    leftBehind(presence('startup.lock'), owner());
    const agent = createAgentPresence(root);
    const recover = vi.fn(async () => undefined);
    await agent.enter(recover);
    expect(agent.others()).toBe(false);
    expect(recover).toHaveBeenCalledTimes(1);
    agent.close();
  });

  it.each([
    ['on another host', { hostname: 'another-host' }],
    ['on another machine of the same name', { machineId: 'another-machine' }],
    ['on a machine its record does not name', { hostname: undefined }],
    [
      'in another container of this machine in this boot',
      { pidNamespace: 'pid:[1]', bootId: readCurrentProcessIdentity().bootId },
    ],
  ])('is kept when it ran %s', async (_where, elsewhere) => {
    // Its pid and its boot say nothing here.
    const owner = { pid: endedPid(), bootId: 'another-boot', ...elsewhere };
    const lock = leftBehind(join(root, '.write.lock'), owner);
    expect(tryDirectoryLock(lock, refuse)).toBeUndefined();
    expect(tryDirectoryLock(lock, refuse)).toBeUndefined();

    leftBehind(presence(`${randomUUID()}.live`), owner);
    const agent = createAgentPresence(root);
    const recover = vi.fn(async () => undefined);
    await agent.enter(recover);
    expect(agent.others()).toBe(true);
    expect(recover).not.toHaveBeenCalled();
    agent.close();
  });
});
