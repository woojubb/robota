/**
 * Clearing the unit's process table: every other process of the unit's user goes, the agent and the
 * processes it descends from never do, and a process that survives or comes back refuses the stop.
 * The table is a fake `/proc` and the signal is a fake killer, and once a real child process of the
 * test is cleared through the real `/proc` of a Linux machine.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { clearOtherProcesses, procfsProcessTable } from '../processes.js';

import type { IClearProcessesOptions, IProcessTable } from '../processes.js';

const MINE = 1000;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A `/proc` of directories: each process a `status` file the way the kernel words it. */
function fakeProc() {
  const root = mkdtempSync(join(tmpdir(), 'fake-proc-'));
  roots.push(root);
  mkdirSync(join(root, 'self'));
  const set = (pid: number, uid: number, parent: number, state = 'S (sleeping)'): void => {
    mkdirSync(join(root, String(pid)), { recursive: true });
    writeFileSync(
      join(root, String(pid), 'status'),
      `Name:\tproc${pid}\nState:\t${state}\nPPid:\t${parent}\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nGid:\t${uid}\t${uid}\t${uid}\t${uid}\n`,
    );
  };
  const drop = (pid: number): void =>
    rmSync(join(root, String(pid)), { recursive: true, force: true });
  return { table: procfsProcessTable(root), set, drop };
}

function options(
  table: IProcessTable,
  kill: (pid: number) => void,
  extra: Partial<IClearProcessesOptions> = {},
): IClearProcessesOptions {
  let now = 0;
  return {
    table,
    uid: MINE,
    self: 100,
    kill,
    sleep: async (ms) => {
      now += ms;
    },
    now: () => now,
    ...extra,
  };
}

/** The unit as a container shows it: init, an entrypoint, the agent, and what the agent spawned. */
function container() {
  const proc = fakeProc();
  proc.set(1, 0, 0);
  proc.set(50, MINE, 1);
  proc.set(100, MINE, 50);
  proc.set(200, MINE, 100);
  proc.set(201, MINE, 1);
  proc.set(202, MINE, 1, 'Z (zombie)');
  proc.set(300, 2000, 1);
  proc.set(2, 0, 0);
  return proc;
}

describe('the process table', () => {
  it('reads the uids, the state and the parent from each status file', () => {
    const proc = container();
    expect(proc.table.read(200)).toEqual({
      uids: [MINE, MINE, MINE, MINE],
      state: 'S',
      parent: 100,
    });
    expect(proc.table.read(202)?.state).toBe('Z');
    expect(proc.table.read(999)).toBeUndefined();
    expect([...proc.table.list()].sort((a, b) => a - b)).toEqual([
      1, 2, 50, 100, 200, 201, 202, 300,
    ]);
  });
});

describe('clearing the process table', () => {
  it('kills every other live process of the user, and the agent, its ancestors and others never', async () => {
    const proc = container();
    const killed: number[] = [];
    const outcome = await clearOtherProcesses(
      options(proc.table, (pid) => {
        killed.push(pid);
        proc.drop(pid);
      }),
    );
    expect(outcome).toEqual({ status: 'cleared', killed: 2 });
    // The agent (100) and its entrypoint (50) stay, as does init, a kernel thread, another user's
    // process and a zombie that can write nothing.
    expect(killed.sort()).toEqual([200, 201]);
  });

  it('looks again and kills what a killed process left behind', async () => {
    const proc = container();
    let spawned = 400;
    const killed: number[] = [];
    const outcome = await clearOtherProcesses(
      options(proc.table, (pid) => {
        killed.push(pid);
        proc.drop(pid);
        // A detached grandchild appears once its parent dies, once.
        if (pid === 200 && spawned === 400) proc.set(spawned++, MINE, 1);
      }),
    );
    expect(outcome).toMatchObject({ status: 'cleared' });
    expect(killed.sort()).toEqual([200, 201, 400]);
  });

  it('refuses to stop when a process survives its signal', async () => {
    const proc = container();
    const outcome = await clearOtherProcesses(
      options(proc.table, (pid) => {
        if (pid === 201) return;
        proc.drop(pid);
      }),
    );
    expect(outcome).toEqual({ status: 'survivors', pids: [201] });
  });

  it('refuses to stop when a process respawns faster than it is cleared, in bounded rounds', async () => {
    const proc = container();
    let next = 500;
    let rounds = 0;
    const outcome = await clearOtherProcesses(
      options(
        proc.table,
        (pid) => {
          proc.drop(pid);
          rounds += 1;
          proc.set(next++, MINE, 1);
        },
        { maxRounds: 3 },
      ),
    );
    expect(outcome.status).toBe('survivors');
    // Three rounds, each signalling what it found: bounded, not an endless chase.
    expect(rounds).toBeLessThan(12);
  });

  it('gives up when the time it was given is spent', async () => {
    const proc = container();
    let now = 0;
    const outcome = await clearOtherProcesses({
      ...options(proc.table, () => undefined, { deadlineMs: 1_000, settleMs: 600 }),
      sleep: async (ms) => {
        now += ms;
      },
      now: () => now,
    });
    expect(outcome.status).toBe('survivors');
    expect(now).toBeLessThanOrEqual(1_200);
  });

  it('does not clear for a root unit, or one whose user is unknown', async () => {
    const proc = container();
    const kill = (): void => {
      throw new Error('nothing may be signalled');
    };
    expect(await clearOtherProcesses(options(proc.table, kill, { uid: 0 }))).toMatchObject({
      status: 'unsafe',
    });
    expect(await clearOtherProcesses(options(proc.table, kill, { uid: undefined }))).toMatchObject({
      status: 'unsafe',
    });
  });

  it('keeps going when a signal fails for a process that is already gone', async () => {
    const proc = container();
    const outcome = await clearOtherProcesses(
      options(proc.table, (pid) => {
        proc.drop(pid);
        throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
      }),
    );
    expect(outcome.status).toBe('cleared');
  });
});

describe.skipIf(!existsSync('/proc/self/status') || process.getuid?.() === 0)(
  'a real child process',
  () => {
    it('is killed through the real /proc, while the test and its ancestors are left alone', async () => {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], {
        stdio: 'ignore',
      });
      const exited = new Promise<string | null>((resolve) =>
        child.once('exit', (_, signal) => resolve(signal)),
      );
      const real = procfsProcessTable();
      // The test shares its user with the machine's other processes; only its own child is in scope.
      const scoped: IProcessTable = {
        list: () => real.list().filter((pid) => pid === child.pid),
        read: (pid) => real.read(pid),
      };
      expect(real.read(child.pid!)?.uids).toContain(process.getuid!());
      try {
        const outcome = await clearOtherProcesses({
          table: scoped,
          uid: process.getuid!(),
          self: process.pid,
          kill: (pid) => process.kill(pid, 'SIGKILL'),
          // The next look follows the death itself: a child not gone yet would be signalled again.
          sleep: async () => void (await exited),
          now: () => 0,
        });
        expect(outcome).toEqual({ status: 'cleared', killed: 1 });
        expect(await exited).toBe('SIGKILL');
        expect(real.read(process.pid)).toBeDefined();
      } finally {
        child.kill('SIGKILL');
      }
    });
  },
);
