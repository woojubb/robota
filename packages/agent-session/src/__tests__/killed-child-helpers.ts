import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { expect } from 'vitest';

/** What a finished child process reports of how it ended. */
export interface IFinishedChild {
  readonly signal: NodeJS.Signals | null;
  readonly status: number | null;
  readonly stderr: string;
}

/** A child process running a script against this package's source. */
export interface ISourceChild {
  readonly pid: number | undefined;
  /** How it ended, once everything it wrote was read. */
  readonly ended: Promise<IFinishedChild>;
  /** The first whole line it writes; rejects with how it ended when it ends without one. */
  firstLine(): Promise<string>;
  /** Kills it outright, so nothing of its own runs, and resolves once it has ended. */
  kill(): Promise<IFinishedChild>;
}

/**
 * Ends a child that hangs, by SIGTERM, which no case here expects. It is below the bound of a test, so
 * how the child ended is what gets reported.
 */
const CHILD_HANG_BOUND_MS = 60_000;
const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

/** The module specifier of a source file of this package, given relative to `src`, for a script. */
export function sourceModule(path: string): string {
  return JSON.stringify(new URL(`../${path}`, import.meta.url).href);
}

/**
 * Runs `script`, an ES module, in a real Node process with `args`. The package's own files are named
 * by their source ({@link sourceModule}); its sibling packages resolve as they do in this process.
 */
export function runSourceChild(script: string, args: readonly string[]): ISourceChild {
  const child = spawn(
    process.execPath,
    ['--conditions=source', '--import', TSX, '--input-type=module', '-e', script, ...args],
    { cwd: PACKAGE_ROOT, stdio: ['ignore', 'pipe', 'pipe'], timeout: CHILD_HANG_BOUND_MS },
  );
  let stdout = '';
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  // Only `close` follows the last of the output; `exit` may come before it.
  const ended = new Promise<IFinishedChild>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({ status, signal, stderr }));
  });
  const line = new Promise<string | undefined>((resolve) => {
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      stdout += text;
      const end = stdout.indexOf('\n');
      if (end !== -1) resolve(stdout.slice(0, end));
    });
    ended.then(
      () => resolve(undefined),
      () => resolve(undefined),
    );
  });
  return {
    pid: child.pid,
    ended,
    firstLine: async () => {
      const first = await line;
      if (first !== undefined) return first;
      const { status, signal, stderr: said } = await ended;
      throw new Error(`The child ended (${status}, ${signal}) without a line: ${said}`);
    },
    kill: () => {
      child.kill('SIGKILL');
      return ended;
    },
  };
}

/**
 * The child ended itself with `process.kill(process.pid, 'SIGKILL')`, so no exit handler ran.
 * POSIX reports that as the signal. Windows has no signals: the same call stops the process at once
 * with a failure status and no signal name, so that is what is asserted there.
 */
export function expectKilled(child: IFinishedChild): void {
  if (process.platform === 'win32') {
    expect(child.signal, child.stderr).toBeNull();
    expect(child.status, child.stderr).not.toBe(0);
    expect(child.status, child.stderr).not.toBeNull();
    return;
  }
  expect(child.signal, child.stderr).toBe('SIGKILL');
}
