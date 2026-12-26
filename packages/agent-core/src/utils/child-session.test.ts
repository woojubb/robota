/**
 * Children in their own session.
 *
 * Off, the policy hands each caller back exactly what it passed, so spawning is plain. On, a child
 * leads its own session and process group, cannot inherit this process's terminal, and its group
 * ends with this process however the process ends.
 *
 * The ending cases run real child processes, because Node's exit sequence and a signal's default
 * action are what is under test.
 */

import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

// Passed through, so every test runs the real call; the plain-mode test reads what `execFile` was given.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});

import {
  enableOwnChildSessions,
  endWithProcess,
  execFileInChildSession,
  holdChildSpawns,
  signalChildGroup,
  withChildSession,
} from '../node.js';
import { openChildBeacon, resetChildSessionsForTesting } from '../testing/index.js';

import type { ChildProcess, ExecFileException } from 'node:child_process';
import type { IBeaconProcess, IChildBeacon } from '../testing/index.js';

const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const nodeSurface = pathToFileURL(fileURLToPath(new URL('../node.ts', import.meta.url))).href;
// Process groups, sessions and the signals that end them: Windows has none of these.
const POSIX = process.platform !== 'win32';
const TIMEOUT_MS = 500;

let beacon: IChildBeacon;

beforeEach(async () => {
  beacon = await openChildBeacon();
});

afterEach(async () => {
  vi.useRealTimers();
  resetChildSessionsForTesting();
  await beacon.close();
});

it('refuses child spawn paths while a handover descriptor is held, then restores them', () => {
  const release = holdChildSpawns();
  try {
    expect(() => withChildSession({ stdio: 'ignore' })).toThrow(/spawn.*handover/iu);
    expect(() => execFileInChildSession(process.execPath, ['-v'], {}, () => {})).toThrow(
      /spawn.*handover/iu,
    );
  } finally {
    release();
  }
  expect(withChildSession({ stdio: 'ignore' })).toEqual({ stdio: 'ignore' });
});

it('keeps child spawns held until every overlapping handover releases its hold', () => {
  const first = holdChildSpawns();
  const second = holdChildSpawns();
  first();
  first();
  expect(() => withChildSession({})).toThrow(/spawn.*handover/iu);
  second();
  expect(withChildSession({})).toEqual({});
});

/**
 * A shell line that says whether the shell leads a process group. A group's id is the pid of its
 * leader, so a group of the shell's own number exists only if it does.
 */
const LEADS_GROUP = 'if kill -0 "-$$"; then echo leads; else echo follows; fi 2>/dev/null';

/** Shell arguments for a leader and a program it started, which both run until they are ended. */
const group = (): string[] => [
  '-c',
  '"$0" -e "$1" & exec "$0" -e "$1"',
  process.execPath,
  beacon.program,
];

/** The two processes of {@link group}, once both run. */
const groupMembers = async (): Promise<IBeaconProcess[]> => [
  await beacon.next(),
  await beacon.next(),
];

const allGone = (processes: readonly IBeaconProcess[]): Promise<unknown> =>
  Promise.all(processes.map(({ gone }) => gone));

/** The timers of the code under test run on a clock that only the test moves; Node's own do not. */
const stopTheClock = (): void => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

function output(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    child.stdout?.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    child.once('error', reject);
    child.once('close', () => resolve(text));
  });
}

describe('while off (plain mode)', () => {
  it('hands every caller back the very options it passed', () => {
    const options = { cwd: '/', stdio: 'inherit' as const };

    expect(withChildSession(options)).toBe(options);
  });

  it('tracks nothing, so no listener is added to the process', () => {
    const exitListeners = process.listenerCount('exit');
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });

    expect(endWithProcess(child)).toBe(child);
    expect(process.listenerCount('exit')).toBe(exitListeners);
  });

  it('signals the direct child only, as callers did before', () => {
    const kill = vi.fn(() => true);
    const processKill = vi.spyOn(process, 'kill');

    signalChildGroup({ pid: 4242, kill } as unknown as ChildProcess, 'SIGTERM');

    expect(kill).toHaveBeenCalledWith('SIGTERM');
    expect(processKill).not.toHaveBeenCalled();
    processKill.mockRestore();
  });

  it.skipIf(!POSIX)('leaves the child in this process group', async () => {
    const child = spawn(
      '/bin/sh',
      ['-c', LEADS_GROUP],
      withChildSession({ stdio: ['ignore', 'pipe', 'ignore'] }),
    );

    expect(await output(child)).toBe('follows\n');
  });

  it('runs execFile itself, with the very options it was given', async () => {
    const options = { windowsHide: true };
    const result = await new Promise<{ error: ExecFileException | null; stdout: string }>(
      (resolve) => {
        execFileInChildSession(
          process.execPath,
          ['-e', 'process.stdout.write("ok")'],
          options,
          (error, stdout) => resolve({ error, stdout }),
        );
      },
    );

    expect(result).toEqual({ error: null, stdout: 'ok' });
    expect(vi.mocked(execFile)).toHaveBeenLastCalledWith(
      process.execPath,
      ['-e', 'process.stdout.write("ok")'],
      options,
      expect.any(Function),
    );
    expect(vi.mocked(execFile).mock.lastCall?.[2]).toBe(options);
  });
});

describe('on Windows', () => {
  it('stays off: a Windows console has no session to leave, and detaching would open a new one', () => {
    enableOwnChildSessions({ platform: 'win32' });
    const options = { stdio: 'inherit' as const };

    expect(withChildSession(options)).toBe(options);
  });
});

describe.skipIf(!POSIX)('while on (secure mode)', () => {
  it('makes each child the leader of its own process group and session', async () => {
    enableOwnChildSessions();
    const child = spawn(
      '/bin/sh',
      ['-c', LEADS_GROUP],
      withChildSession({ stdio: ['ignore', 'pipe', 'ignore'] }),
    );

    expect(await output(child)).toBe('leads\n');
  });

  it('refuses a child that would inherit a terminal descriptor of this process', () => {
    enableOwnChildSessions();

    expect(() => withChildSession({ stdio: 'inherit' })).toThrow(/terminal handover/);
    expect(() => withChildSession({ stdio: ['pipe', 'inherit', 'pipe'] })).toThrow(
      /terminal handover/,
    );
    expect(() => withChildSession({ stdio: ['pipe', 'pipe', 2] })).toThrow(/terminal handover/);
    expect(() => withChildSession({ stdio: [process.stdin, 'pipe', 'pipe'] })).toThrow(
      /terminal handover/,
    );
  });

  // Node's own defaults already hand a child no descriptor of this process's terminal (a sync spawn
  // pipes stderr and copies it afterwards), so only an explicit inheritance needs refusing.
  it('leaves the stdio a caller chose, or left to the default, as it was', () => {
    enableOwnChildSessions();

    expect(withChildSession({ encoding: 'utf8' })).toEqual({ encoding: 'utf8', detached: true });
    expect(withChildSession({ stdio: ['ignore', 'pipe', 'ignore'] })).toEqual({
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: true,
    });
  });

  it('gives a sync spawn its own group too', () => {
    enableOwnChildSessions();
    const result = execFileSync(
      '/bin/sh',
      ['-c', LEADS_GROUP],
      withChildSession({ encoding: 'utf8' }),
    );

    expect(result).toBe('leads\n');
  });

  it('signals the whole group of a tracked child', async () => {
    enableOwnChildSessions();
    const child = endWithProcess(spawn('/bin/sh', group(), withChildSession({ stdio: 'ignore' })));
    const members = await groupMembers();

    signalChildGroup(child, 'SIGTERM');

    await allGone(members);
  });
});

/** Starts a program through {@link execFileInChildSession} and keeps what callers read at the end. */
function start(
  file: string,
  args: readonly string[],
  options: Parameters<typeof execFileInChildSession>[2],
): { child: ChildProcess; result: Promise<Record<string, unknown>> } {
  let child!: ChildProcess;
  const result = new Promise<Record<string, unknown>>((resolve) => {
    child = execFileInChildSession(file, args, options, (error, stdout, stderr) =>
      resolve({
        stdout,
        stderr,
        stdoutLength: stdout.length,
        code: error?.code ?? null,
        killed: error?.killed ?? null,
        // The returned child's own flag, which a signal sent through `child.kill` sets.
        childKilled: child.killed,
        signal: error?.signal ?? null,
        name: error?.name ?? null,
      }),
    );
  });
  return { child, result };
}

it.each([-1, 1.5, NaN, Infinity, 2 ** 31])(
  'refuses a timeout of %d by name in either mode, before a program starts',
  (timeout) => {
    const callback = vi.fn();
    const call = (): ChildProcess =>
      execFileInChildSession(process.execPath, ['-v'], { timeout }, callback);
    vi.mocked(execFile).mockClear();

    expect(call).toThrow(/: timeout must be/u);
    enableOwnChildSessions();
    expect(call).toThrow(/: timeout must be/u);
    expect(execFile).not.toHaveBeenCalled();
    expect(callback).not.toHaveBeenCalled();
  },
);

/** What a call reports whose program ended by itself, with exit code 0. */
const SUCCEEDED = { code: null, killed: null, signal: null, name: null };

describe.skipIf(!POSIX)('execFile in a child session', () => {
  const cases: Array<{
    name: string;
    file: string;
    args: string[];
    options: Parameters<typeof execFileInChildSession>[2];
    aborted?: boolean;
    pick: string[];
  }> = [
    {
      name: 'success',
      file: '/bin/sh',
      args: ['-c', 'printf out; printf err >&2'],
      options: {},
      pick: ['stdout', 'stderr', 'code', 'killed', 'signal'],
    },
    {
      name: 'a non-zero exit',
      file: '/bin/sh',
      args: ['-c', 'printf out; printf err >&2; exit 3'],
      options: { encoding: 'utf8' },
      pick: ['stdout', 'stderr', 'code', 'killed', 'signal'],
    },
    {
      // `cat` waits for input that never comes, so whenever the timeout fires it finds a program.
      name: 'a timeout',
      file: 'cat',
      args: [],
      options: { timeout: 1 },
      pick: ['code', 'killed', 'signal', 'childKilled'],
    },
    {
      // `execFile` keeps what fits under `maxBuffer` and drops the rest.
      name: 'too much output',
      file: '/bin/sh',
      args: ['-c', 'printf %0200d 0; exec cat'],
      options: { maxBuffer: 100 },
      pick: ['code', 'stdoutLength', 'childKilled'],
    },
    {
      name: 'a missing program',
      file: '/nonexistent/program',
      args: [],
      options: {},
      pick: ['code'],
    },
    {
      name: 'an abort',
      file: 'cat',
      args: [],
      options: {},
      aborted: true,
      pick: ['name', 'childKilled'],
    },
  ];

  for (const testCase of cases) {
    it(`reports ${testCase.name} as execFile does`, async () => {
      const run = async (): Promise<Record<string, unknown>> => {
        const controller = new AbortController();
        const { result } = start(
          testCase.file,
          testCase.args,
          testCase.aborted === true
            ? { ...testCase.options, signal: controller.signal }
            : testCase.options,
        );
        if (testCase.aborted === true) controller.abort();
        const read = await result;
        return Object.fromEntries(testCase.pick.map((key) => [key, read[key]]));
      };
      const plain = await run();
      enableOwnChildSessions();

      expect(await run()).toEqual(plain);
    });
  }

  it('reads a timeout of zero as no limit, as execFile does', async () => {
    enableOwnChildSessions();
    stopTheClock();
    const { child, result } = start('cat', [], { timeout: 0 });

    expect(vi.getTimerCount()).toBe(0);
    child.stdin?.end('through');
    expect(await result).toMatchObject({ ...SUCCEEDED, stdout: 'through' });
  });

  // The program has already exited and a descendant still holds its output. On a timeout or an
  // overflow `execFile` lets go of the pipes, so it settles at once rather than when the descendant
  // ends. An abort it ignores once the program has exited, waiting for the output to close. A child
  // session does the same, signalling nothing: the group id of an exited leader may be another
  // process's, so a descendant that outlives its leader is left alone, as `execFile` leaves it.
  describe('while a descendant of the exited program holds the output', () => {
    /** Starts a program that leaves `before` and a beacon's program behind, and waits for its exit. */
    async function leaveDescendant(
      options: Parameters<typeof execFileInChildSession>[2],
      before = '',
    ): Promise<{ result: Promise<Record<string, unknown>>; descendant: IBeaconProcess }> {
      const { child, result } = start(
        '/bin/sh',
        ['-c', '"$0" -e "$1" &', process.execPath, `${before}${beacon.program}`],
        options,
      );
      const [descendant] = await Promise.all([beacon.next(), once(child, 'exit')]);
      return { result, descendant };
    }

    // Node's own timer cannot be made to wait for the program's exit, so what `execFile` reports is
    // written out here.
    it('settles on a timeout as execFile does', async () => {
      enableOwnChildSessions();
      stopTheClock();
      const { result, descendant } = await leaveDescendant({ timeout: TIMEOUT_MS });

      vi.advanceTimersByTime(TIMEOUT_MS);

      expect(await result).toMatchObject(SUCCEEDED);
      await descendant.answers();
    });

    it('settles on too much output as execFile does', async () => {
      const run = async (): Promise<Record<string, unknown>> => {
        const { result, descendant } = await leaveDescendant(
          { maxBuffer: 100 },
          "process.on('SIGUSR2', () => process.stdout.write('x'.repeat(200)));",
        );
        process.kill(descendant.pid, 'SIGUSR2');
        const settled = await result;
        await descendant.answers();
        return settled;
      };
      const plain = await run();
      enableOwnChildSessions();

      expect(plain).toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
      expect(await run()).toEqual(plain);
    });

    it('waits on an abort for the descendant, as execFile does', async () => {
      const run = async (): Promise<Record<string, unknown>> => {
        const controller = new AbortController();
        const { result, descendant } = await leaveDescendant({ signal: controller.signal });
        const settled = vi.fn();
        void result.then(settled);
        controller.abort();
        await descendant.answers();
        expect(settled).not.toHaveBeenCalled();
        descendant.release();
        return result;
      };
      const plain = await run();
      enableOwnChildSessions();

      expect(plain).toMatchObject(SUCCEEDED);
      expect(await run()).toEqual(plain);
    });
  });

  it('does not call back before the call returns when the signal is already aborted', async () => {
    const run = async (): Promise<{ name: string; order: string[] }> => {
      const order: string[] = [];
      const controller = new AbortController();
      controller.abort();
      const name = await new Promise<string>((resolve) => {
        execFileInChildSession('cat', [], { signal: controller.signal }, (error) => {
          order.push('callback');
          resolve(error?.name ?? 'none');
        });
        order.push('returned');
        process.nextTick(() => order.push('tick'));
      });
      return { name, order };
    };
    const plain = await run();
    enableOwnChildSessions();
    const own = await run();

    expect(plain).toEqual({ name: 'AbortError', order: ['returned', 'callback', 'tick'] });
    expect(own).toEqual(plain);
  });

  it('keeps the group registered until the leader is gone when an abort leaves a program that ignores SIGTERM running', async () => {
    const run = async (): Promise<Record<string, unknown>> => {
      const baseline = process.listenerCount('exit');
      const registered = (): boolean => process.listenerCount('exit') > baseline;
      const controller = new AbortController();
      const { child, result } = start(
        process.execPath,
        ['-e', `process.on('SIGTERM', () => undefined);${beacon.program}`],
        { signal: controller.signal },
      );
      // Not `once`, which the error an abort emits would reject.
      const exited = new Promise((resolve) => child.once('exit', resolve));
      const program = await beacon.next();
      controller.abort();
      const { name } = await result;
      // The call has settled, and the program still runs.
      await program.answers();
      const whileRunning = registered();
      program.release();
      await exited;
      return { name, whileRunning, afterExit: registered() };
    };
    const plain = await run();
    enableOwnChildSessions();
    const own = await run();

    expect(plain).toEqual({ name: 'AbortError', whileRunning: false, afterExit: false });
    // The group is this process's to end while its leader runs, and not after.
    expect(own).toEqual({ name: 'AbortError', whileRunning: true, afterExit: false });
  });

  it('signals and registers nothing for a leader that exited while a descendant in another session holds the output', async () => {
    const leaderScript =
      "require('node:child_process').spawn(process.execPath, ['-e', process.argv[1]], " +
      "{ detached: true, stdio: ['ignore', 'inherit', 'ignore'] }).unref();";
    enableOwnChildSessions();
    stopTheClock();
    const baseline = process.listenerCount('exit');
    const kills = vi.spyOn(process, 'kill');
    onTestFinished(() => kills.mockRestore());
    const { child, result } = start(process.execPath, ['-e', leaderScript, beacon.program], {
      timeout: TIMEOUT_MS,
    });
    const [descendant] = await Promise.all([beacon.next(), once(child, 'exit')]);

    expect(process.listenerCount('exit')).toBe(baseline);
    vi.advanceTimersByTime(TIMEOUT_MS);

    expect(await result).toMatchObject(SUCCEEDED);
    await descendant.answers();
    expect(kills).not.toHaveBeenCalled();
    expect(process.listenerCount('exit')).toBe(baseline);
  });

  it('reports killed after the returned child was killed, as execFile does', async () => {
    const run = async (): Promise<Record<string, unknown>> => {
      const { child, result } = start('cat', [], {});
      child.kill();
      const { killed, signal, code } = await result;
      return { killed, signal, code };
    };
    const plain = await run();
    enableOwnChildSessions();
    const own = await run();

    expect(plain).toEqual({ killed: true, signal: 'SIGTERM', code: null });
    expect(own).toEqual(plain);
  });

  it('starts the program in its own group, so its descendants go with it', async () => {
    enableOwnChildSessions();
    const { result } = start('/bin/sh', ['-c', LEADS_GROUP], {});

    expect(await result).toMatchObject({ stdout: 'leads\n' });
  });

  it('ends the group, not only the program, when the timeout fires', async () => {
    enableOwnChildSessions();
    stopTheClock();
    const { result } = start('/bin/sh', group(), { timeout: TIMEOUT_MS });
    const members = await groupMembers();

    vi.advanceTimersByTime(TIMEOUT_MS);

    expect(await result).toMatchObject({ killed: true, signal: 'SIGTERM' });
    await allGone(members);
  });
});

/**
 * A process with own child sessions on starts a group, then ends as `ending` says or by `send`, once
 * the whole group runs. Settles when the process has ended and nothing of the group is left.
 */
async function runEnding(
  ending: string,
  send?: NodeJS.Signals,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  const script = [
    `import { enableOwnChildSessions, endWithProcess, runProcessEndNow, withChildSession } from ${JSON.stringify(nodeSurface)};`,
    "import { spawn } from 'node:child_process';",
    'enableOwnChildSessions();',
    `endWithProcess(spawn('/bin/sh', ${JSON.stringify(group())}, withChildSession({ stdio: 'ignore' })));`,
    `process.stdin.once('data', () => { ${ending} });`,
    'void runProcessEndNow;',
    "process.stdout.write('ready');",
  ].join('\n');
  const parent = spawn(
    process.execPath,
    ['--import', tsx, '--conditions=source', '--input-type=module', '-e', script],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  onTestFinished(() => void parent.kill('SIGKILL'));
  let stderr = '';
  parent.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  const ended = once(parent, 'close') as Promise<[number | null, NodeJS.Signals | null]>;
  const [members] = await Promise.race([
    Promise.all([groupMembers(), once(parent.stdout, 'data')]),
    ended.then(() => {
      throw new Error(`the parent ended before its group ran: ${stderr}`);
    }),
  ]);
  if (send === undefined) parent.stdin.write('end');
  else parent.kill(send);
  const [code, signal] = await ended;
  await allGone(members);
  return { code, signal };
}

describe.skipIf(!POSIX)(
  'a process with own child sessions ends its children however it ends',
  () => {
    it('at a normal exit, keeping its exit code', async () => {
      expect(await runEnding('process.exit(4);')).toEqual({ code: 4, signal: null });
    });

    for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
      it(`on ${signal} that nothing handles, still dying by ${signal}`, async () => {
        expect(await runEnding('', signal)).toEqual({ code: null, signal });
      });
    }

    it('through a crash handler that ends its scope now and rethrows', async () => {
      const { code } = await runEnding(
        "process.on('uncaughtException', (error) => { runProcessEndNow(); throw error; }); throw new Error('crash');",
      );

      expect(code).not.toBe(0);
    });
  },
);
