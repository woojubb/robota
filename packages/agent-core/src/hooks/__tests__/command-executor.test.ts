import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

import { CommandExecutor, outcomeOfExit } from '../executors/command-executor.js';

import type { IHookInput } from '../types.js';

const input: IHookInput = {
  session_id: 'test',
  cwd: process.cwd(),
  hook_event_name: 'SessionStart',
};

/**
 * A command that means the same to `sh` and to PowerShell (the shell the executor resolves on
 * Windows): the script is a double-quoted argument of `node -e` with only single quotes inside it.
 * Shell redirection (`>&2`), `cat`, `kill` and `&&` do not survive that move.
 */
const nodeHook = (script: string): string => `node -e "${script}"`;

const POSIX = process.platform !== 'win32';

// The hooks run in `sh`, not in the login shell of whoever runs the tests; Windows keeps its default.
beforeEach(() => {
  if (POSIX) vi.stubEnv('SHELL', '/bin/sh');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

// Three of these were once the SAME number: a timeout, a signal kill and `exit 1` all resolved to 1,
// which is what made "the gate failed" indistinguishable from "the gate ran".
describe('outcomeOfExit', () => {
  it('exit 0 is allow, carrying stdout', () => {
    expect(outcomeOfExit(0, null, 'hello\n', 'a warning')).toEqual({
      outcome: 'allow',
      source: 'command',
      stdout: 'hello\n',
    });
  });

  it('exit 2 is deny, carrying stderr as the reason', () => {
    expect(outcomeOfExit(2, null, 'ignored', 'no thanks\n')).toEqual({
      outcome: 'deny',
      source: 'command',
      reason: 'no thanks',
    });
  });

  it('exit 2 with no stderr still denies, with a default reason', () => {
    expect(outcomeOfExit(2, null, '', ' \n')).toEqual({
      outcome: 'deny',
      source: 'command',
      reason: 'Blocked by hook',
    });
  });

  // 127 is what a shell reports for a command it cannot find: the shell itself started.
  it.each([1, 3, 127])('exit %i is error/nonzero-exit, not a verdict', (code) => {
    expect(outcomeOfExit(code, null, '', '')).toEqual({
      outcome: 'error',
      source: 'command',
      kind: 'nonzero-exit',
      reason: `Hook exited ${code}`,
    });
  });

  it('a nonzero exit names what the hook wrote to stderr', () => {
    expect(outcomeOfExit(1, null, '', 'it broke\n')).toMatchObject({
      reason: 'Hook exited 1: it broke',
    });
  });

  it('a signal kill is error/nonzero-exit, naming the signal — not exit code 1', () => {
    expect(outcomeOfExit(null, 'SIGTERM', '', '')).toEqual({
      outcome: 'error',
      source: 'command',
      kind: 'nonzero-exit',
      reason: 'Hook terminated by signal SIGTERM',
    });
  });
});

describe('CommandExecutor', () => {
  const executor = new CommandExecutor();

  it('should have type "command"', () => {
    expect(executor.type).toBe('command');
  });

  it.skipIf(!POSIX)('uses a host-selected shell for command hooks', async () => {
    vi.stubEnv('SHELL', '/bin/false');
    const outcome = await new CommandExecutor('/bin/sh').execute(
      { type: 'command', command: 'echo hook-shell-ok' },
      input,
    );
    expect(outcome).toEqual({ outcome: 'allow', source: 'command', stdout: 'hook-shell-ok\n' });
  });

  it('should pass JSON input on stdin', async () => {
    const outcome = await executor.execute(
      { type: 'command', command: nodeHook('process.stdin.pipe(process.stdout)') },
      { ...input, hook_event_name: 'PreToolUse', tool_name: 'Bash' },
    );
    expect(outcome.outcome).toBe('allow');
    if (outcome.outcome !== 'allow') return;
    const parsed = JSON.parse(outcome.stdout) as { session_id: string; tool_name: string };
    expect(parsed.session_id).toBe('test');
    expect(parsed.tool_name).toBe('Bash');
  });

  it('exit 2 reaches the outcome through the shell, with what the hook wrote to stderr', async () => {
    const outcome = await executor.execute(
      { type: 'command', command: nodeHook("console.error('no thanks'); process.exit(2)") },
      input,
    );
    expect(outcome).toEqual({ outcome: 'deny', source: 'command', reason: 'no thanks' });
  });

  // Windows has no signals: a process that is killed there reports a plain exit code.
  it.skipIf(!POSIX)('the signal that ended the shell reaches the outcome', async () => {
    const outcome = await executor.execute({ type: 'command', command: 'kill -TERM $$' }, input);
    expect(outcome).toMatchObject({
      outcome: 'error',
      kind: 'nonzero-exit',
      reason: 'Hook terminated by signal SIGTERM',
    });
  });

  it('a timeout is error/timeout, distinguishable from a nonzero exit', async () => {
    // It never ends by itself, and writes so that it cannot outlive this process: nothing would read it.
    const command = nodeHook("setInterval(() => process.stdout.write('.'), 1000)");
    const outcome = await executor.execute({ type: 'command', command, timeout: 1 }, input);
    expect(outcome).toMatchObject({ outcome: 'error', source: 'command', kind: 'timeout' });
  });

  it('a spawn failure is error/spawn-failure', async () => {
    // Reached only through `child.on('error')`, which a missing COMMAND does not trigger — the shell
    // starts fine and reports 127. An unusable `cwd` makes `spawn` itself fail.
    const outcome = await executor.execute(
      { type: 'command', command: 'echo hi' },
      { ...input, cwd: '/nonexistent/directory' },
    );
    expect(outcome).toMatchObject({ outcome: 'error', source: 'command', kind: 'spawn-failure' });
  });

  // The last is in range as seconds, and no longer once it is in milliseconds.
  it.each([0, -1, NaN, Infinity, 2_147_484])(
    'a timeout of %d seconds is held by no timer: the hook is not started, and the reason names it',
    async (timeout) => {
      const outcome = await executor.execute(
        { type: 'command', command: nodeHook('process.exit(0)'), timeout },
        input,
      );
      expect(outcome).toEqual({
        outcome: 'error',
        source: 'command',
        kind: 'spawn-failure',
        reason: expect.stringContaining(`The timeout of a command hook, ${timeout} seconds,`),
      });
    },
  );

  it('takes a timeout that is a fraction of a second', async () => {
    const outcome = await executor.execute(
      // Far longer than the hook takes, and a fraction once it is in milliseconds.
      { type: 'command', command: nodeHook("console.log('ran')"), timeout: 4000.0001 },
      input,
    );
    expect(outcome).toMatchObject({ outcome: 'allow', source: 'command' });
  });
});
