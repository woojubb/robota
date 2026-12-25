/**
 * A CLI child started by a test. It has no time limit of its own: a start from source takes as long
 * as the machine needs, so a test follows the child's output and 'close', and its own limit is the
 * only bound on a hang. A suite calls `endSourceRuns` after each test to end what a failed or timed
 * out test left running.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { unlessEnded } from './unless-ended.js';

import type { ChildProcessWithoutNullStreams } from 'node:child_process';

const { resolve } = createRequire(import.meta.url);
const tsxLoader = pathToFileURL(resolve('tsx')).href;

/**
 * What Node is given to run a TypeScript entry of this checkout, on every platform. The loader is
 * named by its URL: Node takes the drive letter of a Windows path for a scheme.
 */
export function fromSource(entry: string): readonly string[] {
  return ['--import', tsxLoader, '--conditions=product-source', entry];
}

const cliEntry = fileURLToPath(new URL('../../bin.ts', import.meta.url));

/** What Node is given to run the configured CLI from source. */
export const SOURCE_CLI = fromSource(cliEntry);

/** What Node is given to run it on the SDK of this checkout, as the launcher's `--workspace-sdk` does. */
export const WORKSPACE_SDK_CLI: readonly string[] = [
  '--import',
  pathToFileURL(resolve('tsx/esm')).href,
  '--import',
  new URL('../../../../../scripts/dev/workspace-sdk.mjs', import.meta.url).href,
  '--conditions=product-source',
  cliEntry,
];

export interface ISourceRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface ISourceRun {
  child: ChildProcessWithoutNullStreams;
  /** Settles when the child has closed, and rejects when it never started. */
  ended: Promise<ISourceRunResult>;
  stderr(): string;
  /** A reply from the child, refused with its stderr when the child fails it or ends without it. */
  whileRunning<T>(reply: Promise<T>): Promise<T>;
  /** The first match of `pattern` in its stderr, refused when the child ends without one. */
  said(pattern: RegExp): Promise<RegExpExecArray>;
}

interface ISourceRunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Start the child as the leader of its own process group. */
  detached?: boolean;
}

const running = new Set<ISourceRun>();

/** Start a child whose stdin stays open for the test to write. */
export function spawnSourceRun(
  command: string,
  args: readonly string[],
  options: ISourceRunOptions,
): ISourceRun {
  const child = spawn(command, [...args], { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const ended = new Promise<ISourceRunResult>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (status) => resolve({ status, stdout, stderr }));
  });
  const run: ISourceRun = {
    child,
    ended,
    stderr: () => stderr,
    async whileRunning<T>(reply: Promise<T>): Promise<T> {
      try {
        return await unlessEnded(reply, ended);
      } catch (error) {
        throw new Error(`${(error as Error).message}\n${stderr}`, { cause: error });
      }
    },
    said: (pattern) =>
      run.whileRunning(
        new Promise((resolve) => {
          const look = (): void => {
            const match = pattern.exec(stderr);
            if (match === null) return;
            child.stderr.off('data', look);
            resolve(match);
          };
          child.stderr.on('data', look);
          look();
        }),
      ),
  };
  running.add(run);
  const forget = (): void => void running.delete(run);
  ended.then(forget, forget);
  return run;
}

/** Run a command that reads nothing from stdin, to its end. */
export function runSource(
  command: string,
  args: readonly string[],
  options: ISourceRunOptions,
): Promise<ISourceRunResult> {
  const run = spawnSourceRun(command, args, options);
  run.child.stdin.end();
  return run.ended;
}

export async function endSourceRuns(): Promise<void> {
  await Promise.all(
    [...running].map((run) => {
      run.child.kill('SIGKILL');
      return run.ended.catch(() => undefined);
    }),
  );
}
