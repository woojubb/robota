/**
 * killProcessTree escalation tests against real child processes.
 *
 * These spawn actual processes (some SIGTERM-ignoring via `trap '' TERM`) and assert the
 * SIGTERM → grace → SIGKILL escalation settles on the real exit event, and that a detached
 * child's grandchild is reaped by the process-group kill (the grandchild-survival
 * regression this helper exists to fix).
 */
import { spawn, spawnSync } from 'node:child_process';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_KILL_GRACE_MS, killProcessTree } from '../kill-process';

import type { ChildProcess } from 'node:child_process';

// Passes through: on Windows the tree is ended by running taskkill, which no signal spy would see.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) };
});

const isPosix = process.platform !== 'win32';
const spawned: ChildProcess[] = [];

function track(child: ChildProcess): ChildProcess {
  spawned.push(child);
  return child;
}

/**
 * Resolves once the child prints its `ready` line, to the pid on that line if there is one. Rejects
 * if the child ends first. It keeps both pipes flowing afterwards, so `close` can arrive.
 */
function readyOf(child: ChildProcess): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let output = '';
    const read = (chunk: Buffer): void => {
      output += chunk.toString('utf8');
      const match = /ready(?: (\d+))?\n/.exec(output);
      if (match) resolve(Number(match[1]));
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.once('close', (code, signal) =>
      reject(new Error(`child ended (${signal ?? code}) before it was ready: ${output}`)),
    );
  });
}

function exitedOf(child: ChildProcess): Promise<void> {
  return new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once('exit', () => resolve());
  });
}

/**
 * `close` follows the exit of the child and of every descendant holding its pipes, reaped or not.
 * Call it before the kill.
 */
function closedOf(child: ChildProcess): Promise<void> {
  return new Promise<void>((resolve) => child.once('close', () => resolve()));
}

const IDLE = 'setInterval(() => {}, 1000)';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const child of spawned) {
    try {
      // The group can still have members after the child is gone.
      if (child.pid) process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* best effort */
    }
    try {
      child.kill('SIGKILL');
    } catch {
      /* best effort */
    }
  }
  spawned.length = 0;
});

describe('killProcessTree', () => {
  it('exposes the shared grace default', () => {
    expect(DEFAULT_KILL_GRACE_MS).toBe(2000);
  });

  it('refuses a child that never spawned, naming the helper and the missing pid', async () => {
    const unspawned = {
      pid: undefined,
      exitCode: null,
      signalCode: null,
    } as unknown as ChildProcess;

    await expect(killProcessTree(unspawned)).rejects.toThrow(
      'killProcessTree was called with a child that never spawned: it has no pid.',
    );
  });

  it('resolves immediately for an already-exited child without signalling', async () => {
    const child = track(spawn(process.execPath, ['-e', ''], { detached: isPosix }));
    await exitedOf(child);
    const processKill = vi.spyOn(process, 'kill');
    const childKill = vi.spyOn(child, 'kill');

    await killProcessTree(child);

    expect(processKill).not.toHaveBeenCalled();
    expect(childKill).not.toHaveBeenCalled();
  });

  it('a cooperative child exits on SIGTERM without the escalation', async () => {
    const child = track(spawn(process.execPath, ['-e', IDLE], { detached: isPosix }));
    // The grace is on a clock that never advances, so only the child's exit can resolve the call. The
    // look at what else is left goes on in real time.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const killed = killProcessTree(child, { graceMs: 5000, processGroup: isPosix });
    vi.useRealTimers();

    await killed;

    // Windows ends the tree with taskkill, which leaves an exit code and no signal.
    if (isPosix) expect(child.signalCode).toBe('SIGTERM');
    else expect(child.exitCode).not.toBeNull();
  });

  it.runIf(isPosix)('a SIGTERM-ignoring child is SIGKILLed after the grace window', async () => {
    // trap '' TERM ignores SIGTERM; only SIGKILL can end it. `echo ready` runs after the trap is
    // installed.
    const child = track(
      spawn('sh', ['-c', "trap '' TERM; echo ready; while true; do sleep 0.2; done"], {
        detached: true,
      }),
    );
    await readyOf(child);
    const group = -(child.pid as number);
    const processKill = vi.spyOn(process, 'kill');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const killed = killProcessTree(child, { graceMs: 400, processGroup: true });
    vi.advanceTimersByTime(399);
    expect(processKill).not.toHaveBeenCalledWith(group, 'SIGKILL');
    vi.advanceTimersByTime(1);
    expect(processKill).toHaveBeenCalledWith(group, 'SIGKILL');
    vi.useRealTimers();

    await killed;
    expect(child.signalCode).toBe('SIGKILL');
  });

  it.runIf(isPosix)('reaps a grandchild via the process-group kill', async () => {
    // The shell (direct child) backgrounds `sleep` (grandchild), which holds the shell's stdout. A
    // non-group SIGTERM would kill only the shell and orphan the sleep; a process-group kill reaps
    // both.
    const child = track(spawn('sh', ['-c', `sleep 120 & echo ready $!; wait`], { detached: true }));
    await readyOf(child);
    const closed = closedOf(child);

    await killProcessTree(child, { graceMs: 600, processGroup: true });

    await closed;
  });

  it('ends a descendant that holds the stdio pipes open, so the child closes', async () => {
    // A shell that runs a program leaves that program holding the shell's stdout. Ending only the
    // direct child leaves it running and the pipes open, so `close` never arrives and a caller that
    // waits on it (a scheduled fire, a background process) waits forever.
    const parentScript = [
      "const { spawn } = require('node:child_process');",
      `const g = spawn(process.execPath, ['-e', ${JSON.stringify(IDLE)}], { stdio: 'inherit' });`,
      "process.stdout.write('ready ' + g.pid + '\\n');",
      `${IDLE};`,
    ].join('\n');
    const child = track(spawn(process.execPath, ['-e', parentScript], { detached: isPosix }));
    await readyOf(child);
    const closed = closedOf(child);

    await killProcessTree(child, { graceMs: 5000, processGroup: isPosix });

    await closed;
  });

  it.skipIf(isPosix)(
    'is not over while a descendant that outlives the child still ends',
    async () => {
      const child = track(spawn(process.execPath, ['-e', IDLE]));
      const descendant = track(spawn(process.execPath, ['-e', IDLE]));
      // taskkill names both and returns while they end; here the child is the first to be gone.
      vi.mocked(spawnSync).mockImplementationOnce(() => {
        child.kill();
        const stdout = `PID ${descendant.pid} (child process of PID ${child.pid})\r\nPID ${child.pid} (child process of PID ${process.pid})\r\n`;
        return { stdout, stderr: '' } as ReturnType<typeof spawnSync>;
      });
      const exited = exitedOf(child);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      let over = false;
      const killed = killProcessTree(child).then(() => (over = true));

      await exited;
      await vi.advanceTimersByTimeAsync(500);
      expect(over).toBe(false);

      descendant.kill();
      await exitedOf(descendant);
      await vi.runAllTimersAsync();
      await killed;
    },
  );

  it('runs preKill before signalling and tolerates a throwing preKill', async () => {
    const order: string[] = [];
    const child = track(spawn(process.execPath, ['-e', IDLE], { detached: isPosix }));
    child.on('exit', () => order.push('exit'));
    const processKill = vi.spyOn(process, 'kill');
    const childKill = vi.spyOn(child, 'kill');
    const taskkill = vi.mocked(spawnSync);
    taskkill.mockClear();
    const signals = (): number =>
      processKill.mock.calls.length + childKill.mock.calls.length + taskkill.mock.calls.length;
    let signalsBeforePreKill: number | undefined;

    await killProcessTree(child, {
      graceMs: 5000,
      processGroup: isPosix,
      preKill: () => {
        order.push('preKill');
        signalsBeforePreKill = signals();
        throw new Error('preKill boom — must be swallowed');
      },
    });

    expect(signalsBeforePreKill).toBe(0);
    expect(signals()).toBeGreaterThan(0);
    expect(order[0]).toBe('preKill');
    expect(order).toContain('exit');
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  });

  describe.skipIf(!isPosix)('process-group members that outlive the direct child', () => {
    const IGNORE_TERM = "process.on('SIGTERM', () => {});";

    /**
     * Spawns a detached leader that runs `leaderSource` and starts a grandchild in its own group.
     * The grandchild reports its pid on the shared stdout once its own setup has run, so no signal
     * can reach it before its signal handling is installed.
     */
    async function spawnGroup(
      grandchildSource: string,
      leaderSource: string,
    ): Promise<{ child: ChildProcess; grandchildPid: number }> {
      const leader = [
        "const { spawn } = require('node:child_process');",
        leaderSource,
        `const g = spawn(process.execPath, ['-e', ${JSON.stringify(`${grandchildSource}; process.stdout.write('ready ' + process.pid + '\\n');`)}], { stdio: ['ignore', 'inherit', 'ignore'] });`,
        'g.unref();',
      ].join('\n');
      const child = track(spawn(process.execPath, ['-e', leader], { detached: true }));
      return { child, grandchildPid: await readyOf(child) };
    }

    it('ends a grandchild that remains after the child exited before the call', async () => {
      const { child, grandchildPid } = await spawnGroup(IDLE, '');
      await exitedOf(child);
      expect(() => process.kill(grandchildPid, 0)).not.toThrow();
      const closed = closedOf(child);

      await killProcessTree(child, { graceMs: 1000, processGroup: true });

      await closed;
    });

    it('kills a SIGTERM-ignoring grandchild left behind by an exited child', async () => {
      const { child } = await spawnGroup(`${IGNORE_TERM} ${IDLE}`, '');
      await exitedOf(child);
      const closed = closedOf(child);

      await killProcessTree(child, { graceMs: 300, processGroup: true });

      await closed;
    });

    it('ends a grandchild that ignores SIGTERM when the child exits during the grace', async () => {
      // The child obeys SIGTERM while the grandchild ignores the request, so only the escalation
      // can end it.
      const { child } = await spawnGroup(
        `${IGNORE_TERM} ${IDLE}`,
        `process.on('SIGTERM', () => process.exit(0)); ${IDLE};`,
      );
      const exited = exitedOf(child);
      const closed = closedOf(child);
      const group = -(child.pid as number);
      const processKill = vi.spyOn(process, 'kill');
      // The grace passes only when the test advances it.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

      const killed = killProcessTree(child, { graceMs: 500, processGroup: true });
      await exited;
      expect(child.exitCode).toBe(0);
      await vi.advanceTimersByTimeAsync(499);
      expect(processKill).not.toHaveBeenCalledWith(group, 'SIGKILL');
      await vi.advanceTimersByTimeAsync(1);
      expect(processKill).toHaveBeenCalledWith(group, 'SIGKILL');
      // The group is then polled until it is empty, on the same clock.
      await vi.runAllTimersAsync();

      await killed;
      await closed;
    });

    it('resolves quietly when the group never existed', async () => {
      const child = track(spawn(process.execPath, ['-e', ''], { detached: false }));
      await exitedOf(child);

      await expect(killProcessTree(child, { processGroup: true })).resolves.toBeUndefined();
    });
  });
});
