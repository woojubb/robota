/**
 * A command hook is a program a repository or user configured: in secure mode it runs in its own
 * session, so it cannot reach the owner's terminal, and its timeout ends everything it started. In
 * plain mode it runs exactly as before, in this process's group.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { enableOwnChildSessions } from '../../node.js';
import { openChildBeacon, resetChildSessionsForTesting } from '../../testing/index.js';
import { CommandExecutor } from '../executors/command-executor.js';

import type { IChildBeacon } from '../../testing/index.js';
import type { IHookInput } from '../types.js';

const input: IHookInput = {
  session_id: 'test',
  cwd: process.cwd(),
  hook_event_name: 'SessionStart',
};

let beacon: IChildBeacon;

beforeEach(async () => {
  beacon = await openChildBeacon();
});

afterEach(async () => {
  vi.useRealTimers();
  resetChildSessionsForTesting();
  await beacon.close();
});

/**
 * Whether the hook leads a process group, as the hook says. A group's id is the pid of its leader, so
 * a group of the hook's own number exists only if it does.
 */
async function hookLeadsGroup(): Promise<boolean> {
  const outcome = await new CommandExecutor('/bin/sh').execute(
    { type: 'command', command: 'if kill -0 "-$$"; then echo yes; else echo no; fi 2>/dev/null' },
    input,
  );
  if (outcome.outcome !== 'allow') throw new Error(`hook did not run: ${JSON.stringify(outcome)}`);
  return outcome.stdout === 'yes\n';
}

// Process groups and sessions are POSIX: Windows has neither.
describe.skipIf(process.platform === 'win32')('a command hook and the terminal session', () => {
  it('runs in this process group in plain mode, as before (guard)', async () => {
    expect(await hookLeadsGroup()).toBe(false);
  });

  it('leads its own session and group in secure mode', async () => {
    enableOwnChildSessions();
    expect(await hookLeadsGroup()).toBe(true);
  });

  it('ends what it started when its timeout fires in secure mode', async () => {
    enableOwnChildSessions();
    // The hook's timeout runs on this clock, which only the test moves.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const outcome = new CommandExecutor('/bin/sh').execute(
      { type: 'command', command: '"$NODE" -e "$PROGRAM" & wait', timeout: 1 },
      { ...input, env: { NODE: process.execPath, PROGRAM: beacon.program } },
    );
    const started = await beacon.next();

    vi.advanceTimersByTime(1000);

    expect(await outcome).toMatchObject({ outcome: 'error', kind: 'timeout' });
    await started.gone;
  });

  it.each(['plain', 'secure'])(
    'answers for a hook that ignores the polite signal only once it is killed after the grace, in %s mode',
    async (mode) => {
      if (mode === 'secure') enableOwnChildSessions();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const program = `process.on('SIGTERM', () => {}); ${beacon.program}`;
      const outcome = new CommandExecutor('/bin/sh').execute(
        { type: 'command', command: 'exec "$NODE" -e "$PROGRAM"', timeout: 1 },
        { ...input, env: { NODE: process.execPath, PROGRAM: program } },
      );
      const settled = vi.fn();
      void outcome.then(settled);
      const started = await beacon.next();

      vi.advanceTimersByTime(1000 + 1999);
      await started.answers();
      expect(settled).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(await outcome).toMatchObject({ outcome: 'error', kind: 'timeout' });
      await started.gone;
    },
  );

  // Guard: without a controlling terminal (CI, this runner) the hook fails either way; agent-cli's pty
  // test shows the same hook opening the terminal in plain mode. The open runs in a subshell and the
  // hook exits 1 when it fails: dash (Linux's /bin/sh) exits a shell whose `exec` redirection fails
  // with status 2, which is a hook's way of saying deny, while bash exits 1.
  it('fails with its own error when it needs a terminal in secure mode (guard)', async () => {
    enableOwnChildSessions();
    const outcome = await new CommandExecutor('/bin/sh').execute(
      { type: 'command', command: '(exec 3</dev/tty) || exit 1' },
      input,
    );

    expect(outcome).toMatchObject({ outcome: 'error', kind: 'nonzero-exit' });
    expect(outcome.outcome === 'error' && outcome.reason).toMatch(/\/dev\/tty/u);
  });
});
