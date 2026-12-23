import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { holdProcessMarker, leaveProcessMarker } from '@robota-sdk/agent-os/node-lock/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RefusedError } from '../../kernel/refused.js';
import { createAgentPresence } from '../node/presence.js';
import { LOCK_FOLDER, createStateFiles } from '../node/state-files.js';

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

/** The folder the locks of a state folder are kept in, and the file of one of them. */
const locksOf = (folder: string): string => join(folder, LOCK_FOLDER);
const lockFile = (folder: string, name: string): string => join(locksOf(folder), `${name}.owner`);

describe('the locks of the host', () => {
  it('hands a held lock to nobody else until it is released', () => {
    const files = createStateFiles(root, { tighten: false });
    const another = createStateFiles(root, { tighten: false });
    const first = files.tryLock('held', refuse);
    expect(first).toBeDefined();
    expect(existsSync(lockFile(root, 'held'))).toBe(true);
    expect(files.tryLock('held', refuse)).toBeUndefined();
    expect(another.tryLock('held', refuse)).toBeUndefined();
    first?.release();
    expect(existsSync(lockFile(root, 'held'))).toBe(false);
    const again = another.tryLock('held', refuse);
    expect(again).toBeDefined();
    again?.release();
  });

  it('lists the locks that stand, says which were left behind, and removes only those', () => {
    const files = createStateFiles(root, { tighten: false });
    expect(files.locks()).toEqual([]);
    const held = files.tryLock('held', refuse);
    leaveProcessMarker(locksOf(root), 'left');
    expect([...files.locks()].sort()).toEqual(['held', 'left']);
    expect(files.lockWasLeft('held')).toBe(false);
    expect(files.lockWasLeft('left')).toBe(true);
    expect(files.lockWasLeft('never-taken')).toBe(false);

    expect(() => files.removeLock('held', refuse)).toThrow(AskedForRefusal);
    files.removeLock('left', refuse);
    files.removeLock('never-taken', refuse);
    expect(files.locks()).toEqual(['held']);
    held?.release();
    expect(files.locks()).toEqual([]);
  });

  it.skipIf(!posix || process.getuid?.() === 0)(
    'raises the error of whoever asks when the lock cannot be made, whichever feature that is',
    async () => {
      mkdirSync(join(root, 'closed'));
      chmodSync(join(root, 'closed'), 0o500);
      try {
        const closed = createStateFiles(join(root, 'closed'), { tighten: false });
        expect(() => closed.tryLock('write', refuse)).toThrow(AskedForRefusal);
        const locked = closed.lock('write', 'The example', refuse);
        const failure = await locked(async () => 'never').catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(AskedForRefusal);
        expect((failure as Error).message).toBe('The example cannot be locked');
      } finally {
        chmodSync(join(root, 'closed'), 0o700);
      }
    },
  );
});

const stateFilesUrl = new URL('../node/state-files.ts', import.meta.url).href;
const presenceUrl = new URL('../node/presence.ts', import.meta.url).href;

/** Another agent on this state folder, in a process of its own: it holds the write lock and its presence. */
async function agentInAnotherProcess(): Promise<{ readonly id: string; kill(): Promise<void> }> {
  const program = `
    import { createStateFiles } from ${JSON.stringify(stateFilesUrl)};
    import { createAgentPresence } from ${JSON.stringify(presenceUrl)};
    const refuse = (reason) => new Error(reason);
    const held = createStateFiles(${JSON.stringify(root)}, { tighten: false }).tryLock('write', refuse);
    const presence = createAgentPresence(${JSON.stringify(root)});
    await presence.enter(async () => undefined);
    process.send({ held: held !== undefined, id: presence.id });
    setInterval(() => undefined, 60_000);
  `;
  const child = spawn(
    process.execPath,
    ['--conditions=source', '--import', 'tsx', '--input-type=module', '-e', program],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const ready = await new Promise<{ held: boolean; id: string }>((resolve, reject) => {
    child.once('message', (value) => resolve(value as { held: boolean; id: string }));
    child.once('exit', (code) => reject(new Error(`the other agent exited with ${code}`)));
    child.once('error', reject);
  });
  if (!ready.held) throw new Error('the other agent did not get the write lock');
  return {
    id: ready.id,
    kill: async () => {
      child.kill('SIGKILL');
      await exited;
    },
  };
}

describe('what another agent holds, and what it leaves when it is killed', () => {
  it('keeps the lock and the work of an agent that runs, and takes both at once when it was killed', async () => {
    const other = await agentInAnotherProcess();
    const files = createStateFiles(root, { tighten: false });
    const agent = createAgentPresence(root);
    const recover = vi.fn(async () => undefined);
    try {
      expect(files.tryLock('write', refuse)).toBeUndefined();
      expect(files.lockWasLeft('write')).toBe(false);
      await agent.enter(recover);
      expect(agent.others()).toBe(true);
      expect(agent.ownerExited(other.id)).toBe(false);
      expect(recover).not.toHaveBeenCalled();

      await other.kill();

      expect(files.lockWasLeft('write')).toBe(true);
      const taken = files.tryLock('write', refuse);
      expect(taken).toBeDefined();
      taken?.release();
      expect(agent.others()).toBe(false);
      expect(agent.ownerExited(other.id)).toBe(true);
      // What the killed agent held is now a file that says it has ended.
      expect(agent.stoppedOwners()).toEqual([other.id]);
      expect(files.folder('.agent-presence').locks()).toEqual([agent.id]);
    } finally {
      await other.kill();
      agent.close();
    }
    const next = createAgentPresence(root);
    await next.enter(recover);
    expect(recover).toHaveBeenCalledTimes(1);
    next.close();
  }, 30_000);
});

describe('what an agent that ended left behind', () => {
  const presenceLocks = (): string => locksOf(join(root, '.agent-presence'));

  it.each([
    ['in this start of this machine', {}],
    ['before this machine restarted', { bootId: 'an-earlier-boot' }],
  ])('is cleared when it ran %s', async (_where, owner) => {
    leaveProcessMarker(locksOf(root), 'write', owner);
    const taken = createStateFiles(root, { tighten: false }).tryLock('write', refuse);
    expect(taken).toBeDefined();
    taken?.release();

    leaveProcessMarker(presenceLocks(), `${randomUUID()}.live`, owner);
    leaveProcessMarker(presenceLocks(), 'startup', owner);
    const agent = createAgentPresence(root);
    const recover = vi.fn(async () => undefined);
    await agent.enter(recover);
    expect(agent.others()).toBe(false);
    expect(recover).toHaveBeenCalledTimes(1);
    agent.close();
  });

  it.each([
    ['on another machine', { hostname: 'another-host', bootId: 'another-boot' }],
    [
      'on another machine of the same name',
      { machineId: 'another-machine', bootId: 'another-boot' },
    ],
    ['on this machine through another mount of the folder', { device: 'another-device' }],
  ])('is kept when it ran %s', async (_where, owner) => {
    leaveProcessMarker(locksOf(root), 'write', owner);
    const files = createStateFiles(root, { tighten: false });
    expect(files.tryLock('write', refuse)).toBeUndefined();
    expect(files.lockWasLeft('write')).toBe(false);
    expect(() => files.removeLock('write', refuse)).toThrow(AskedForRefusal);

    leaveProcessMarker(presenceLocks(), `${randomUUID()}.live`, owner);
    const agent = createAgentPresence(root);
    const recover = vi.fn(async () => undefined);
    await agent.enter(recover);
    expect(agent.others()).toBe(true);
    expect(recover).not.toHaveBeenCalled();
    agent.close();
  });

  // An agent stops looking at nobody: whichever of the two marks the folder lists first, the one that
  // ended is recorded as ended beside one that runs.
  it.each([
    [
      'before',
      '11111111-1111-4111-8111-111111111111.live',
      '99999999-9999-4999-8999-999999999999.live',
    ],
    [
      'after',
      '99999999-9999-4999-8999-999999999999.live',
      '11111111-1111-4111-8111-111111111111.live',
    ],
  ])(
    'is cleared when its mark is named %s that of an agent that runs',
    async (_order, ended, running) => {
      const held = [ended, running]
        .sort()
        .map((name) => [name, holdProcessMarker(presenceLocks(), name)] as const);
      held.find(([name]) => name === ended)?.[1].abandon();
      const agent = createAgentPresence(root);
      const recover = vi.fn(async () => undefined);
      try {
        await agent.enter(recover);
        expect(agent.others()).toBe(true);
        expect(recover).not.toHaveBeenCalled();
        expect(agent.stoppedOwners()).toEqual([ended]);
        expect(
          [...createStateFiles(join(root, '.agent-presence'), { tighten: false }).locks()].sort(),
        ).toEqual([agent.id, running].sort());
      } finally {
        agent.close();
        for (const [, mark] of held) mark.abandon();
      }
    },
  );

  it('is kept when its file does not say who held it', async () => {
    mkdirSync(presenceLocks(), { recursive: true });
    writeFileSync(
      join(presenceLocks(), `${randomUUID()}.live.owner`),
      JSON.stringify({ pid: 4242, hostname: 'this-host' }),
    );
    const agent = createAgentPresence(root);
    const recover = vi.fn(async () => undefined);
    await agent.enter(recover);
    expect(agent.others()).toBe(true);
    expect(recover).not.toHaveBeenCalled();
    agent.close();
  });
});
