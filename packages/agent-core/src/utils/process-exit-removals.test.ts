/**
 * Directories a process registers for removal are gone however it ends — a normal exit, a hangup,
 * an interrupt, a termination request, or a crash handler that rethrows — and the process ends exactly
 * as it would have without them: the same exit code, or death by the same signal.
 *
 * The signal and exit cases run real child processes, because a signal's default action and Node's
 * exit sequence are what is under test and neither can be faked in-process.
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { removeDirectoryOnProcessExit, runProcessEndNow } from '../node.js';
import { openChildBeacon } from '../testing/index.js';

import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { IBeaconProcess, IChildBeacon } from '../testing/index.js';

const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const nodeSurface = pathToFileURL(fileURLToPath(new URL('../node.ts', import.meta.url))).href;

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'process-exit-removals-')));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function scratch(name: string): string {
  const directory = join(root, name);
  mkdirSync(directory);
  writeFileSync(join(directory, 'content.txt'), 'conversation content');
  return directory;
}

type TEnd = [code: number | null, signal: NodeJS.Signals | null];

interface IScript {
  readonly process: ChildProcessWithoutNullStreams;
  /** Settles with how the script ended. */
  readonly ended: Promise<TEnd>;
  /** What the script says next; rejects with what it wrote on standard error if it ended instead. */
  nextLine(): Promise<string>;
}

/** Runs `lines` as an ES module that can import the Node entry's source. */
function runScript(lines: readonly string[], ...args: string[]): IScript {
  const child = spawn(process.execPath, [
    '--import',
    tsx,
    '--conditions=source',
    '--input-type=module',
    '-e',
    lines.join('\n'),
    ...args,
  ]);
  onTestFinished(() => void child.kill('SIGKILL'));
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    process: child,
    ended: once(child, 'close') as Promise<TEnd>,
    nextLine: async () => {
      const line = await output.next();
      if (line.done === true) throw new Error(`The script has ended: ${stderr}`);
      return line.value;
    },
  };
}

/**
 * Starts a process that registers a fresh scratch directory under `root` and runs `setup`. It then
 * runs until something ends it.
 */
async function startOwner(setup = ''): Promise<IScript & { readonly directory: string }> {
  const script = runScript(
    [
      `import { removeDirectoryOnProcessExit } from ${JSON.stringify(nodeSurface)};`,
      "const directory = (await import('node:fs')).mkdtempSync(process.argv[1] + '/scratch-');",
      "(await import('node:fs')).writeFileSync(directory + '/content.txt', 'conversation content');",
      'removeDirectoryOnProcessExit(directory);',
      setup,
      "process.stdout.write(directory + '\\n');",
      'setInterval(() => {}, 1000);',
    ],
    root,
  );
  const directory = await script.nextLine();
  expect(existsSync(directory)).toBe(true);
  return { ...script, directory };
}

describe('one registry for the whole process', () => {
  it('adds at most one exit listener however many directories register, and none once all are cancelled', () => {
    const before = process.listenerCount('exit');
    const warnings: string[] = [];
    const onWarning = (warning: Error): void => {
      warnings.push(warning.name);
    };
    process.on('warning', onWarning);
    try {
      const cancels = Array.from({ length: 12 }, (_, index) =>
        removeDirectoryOnProcessExit(scratch(`many-${index}`)),
      );

      expect(process.listenerCount('exit') - before).toBeLessThanOrEqual(1);
      for (const cancel of cancels) cancel();
      expect(process.listenerCount('exit')).toBe(before);
    } finally {
      process.off('warning', onWarning);
    }
    expect(warnings).not.toContain('MaxListenersExceededWarning');
  });

  it('removes every registered directory when asked to now, and a second request changes nothing', () => {
    const first = scratch('first');
    const second = scratch('second');
    const cancelFirst = removeDirectoryOnProcessExit(first);
    removeDirectoryOnProcessExit(second);

    runProcessEndNow();

    expect(existsSync(first)).toBe(false);
    expect(existsSync(second)).toBe(false);
    expect(() => runProcessEndNow()).not.toThrow();
    expect(() => cancelFirst()).not.toThrow();
  });
});

describe('a process that ends on its own', () => {
  it('removes its registered directory at a normal exit and keeps its exit code', async () => {
    const owner = await startOwner("process.stdin.on('end', () => process.exit(3)).resume();");

    owner.process.stdin.end();

    expect(await owner.ended).toEqual([3, null]);
    expect(existsSync(owner.directory)).toBe(false);
  });
});

// A process on Windows receives no signals.
describe.skipIf(process.platform === 'win32')('a process that receives a signal', () => {
  for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
    it(`removes its registered directory on ${signal} and still dies by ${signal}`, async () => {
      const owner = await startOwner();

      owner.process.kill(signal);

      expect(await owner.ended).toEqual([null, signal]);
      expect(existsSync(owner.directory)).toBe(false);
    });
  }

  it('leaves the signal to a handler the process installed, and removes at the exit that handler makes', async () => {
    const owner = await startOwner("process.on('SIGINT', () => process.exit(0));");

    owner.process.kill('SIGINT');

    expect(await owner.ended).toEqual([0, null]);
    expect(existsSync(owner.directory)).toBe(false);
  });

  it('leaves a signal the process own handler ignores, and removes at the exit that comes later', async () => {
    const owner = await startOwner(
      "process.on('SIGTERM', () => process.stdout.write('ignored\\n'));" +
        "process.stdin.on('end', () => process.exit(5)).resume();",
    );

    owner.process.kill('SIGTERM');
    expect(await owner.nextLine()).toBe('ignored');
    expect(existsSync(owner.directory)).toBe(true);
    owner.process.stdin.end();

    expect(await owner.ended).toEqual([5, null]);
    expect(existsSync(owner.directory)).toBe(false);
  });

  it('gets along with signal-exit, which also acts only when every listener is its own', async () => {
    // The protocol of signal-exit 3 (which Ink loads): one listener per loaded copy, counted on
    // `process.__signal_exit_emitter__`; it runs its exit handlers and re-raises only when every
    // listener on the signal is one of its copies.
    const marker = join(root, 'signal-exit-ran');
    const owner = await startOwner(
      [
        "const { writeFileSync } = await import('node:fs');",
        'process.__signal_exit_emitter__ = { count: 1 };',
        'const listener = () => {',
        "  if (process.listeners('SIGHUP').length !== process.__signal_exit_emitter__.count) return;",
        `  writeFileSync(${JSON.stringify(marker)}, 'ran');`,
        "  process.removeListener('SIGHUP', listener);",
        "  process.kill(process.pid, 'SIGHUP');",
        '};',
        "process.on('SIGHUP', listener);",
      ].join('\n'),
    );

    owner.process.kill('SIGHUP');

    expect(await owner.ended).toEqual([null, 'SIGHUP']);
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(owner.directory)).toBe(false);
  });
});

// Process groups and their signals are POSIX: Windows has neither.
describe.skipIf(process.platform === 'win32')(
  'a child group registered through the Node entry',
  () => {
    let beacon: IChildBeacon;

    beforeEach(async () => {
      beacon = await openChildBeacon();
    });

    afterEach(async () => {
      await beacon.close();
    });

    /**
     * Runs a process that starts a program in a group of its own, registers that group through the
     * Node entry, runs `then`, and exits once the program runs. Settles after that exit.
     */
    async function runGroupOwner(then = ''): Promise<IBeaconProcess> {
      const owner = runScript([
        `import { endProcessGroupOnProcessExit } from ${JSON.stringify(nodeSurface)};`,
        "const { spawn } = await import('node:child_process');",
        `const member = spawn(process.execPath, ['-e', ${JSON.stringify(beacon.program)}], { detached: true, stdio: 'ignore' });`,
        'const cancelEnd = endProcessGroupOnProcessExit(member.pid);',
        then,
        "process.stdin.on('end', () => process.exit(0)).resume();",
        "process.stdout.write('registered\\n');",
      ]);
      expect(await owner.nextLine()).toBe('registered');
      const member = await beacon.next();
      owner.process.stdin.end();
      expect(await owner.ended).toEqual([0, null]);
      return member;
    }

    it('is gone once the registering process exits', async () => {
      const member = await runGroupOwner();

      // Nothing else ends it: it stays until it is killed.
      await member.gone;
    });

    it('is left running when its registration was cancelled', async () => {
      const member = await runGroupOwner('cancelEnd();');

      await member.answers();
    });
  },
);
