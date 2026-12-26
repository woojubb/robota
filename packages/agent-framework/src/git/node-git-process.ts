/**
 * The Node implementation of the git port every `/git` verb runs git through.
 *
 * argv only: `spawn` without a shell, so no user token is ever parsed as shell syntax; stdin is
 * closed at once, so whatever reads it sees EOF instead of hanging; output is capped, the child is
 * bounded by a timeout, and every way a run can end is a typed outcome rather than a throw. Exit
 * codes are DATA: `diff --cached --quiet` answers with 1, and that is an answer, not an error.
 *
 * A run that is stopped, by its timeout, an abort or the output cap, settles only after git has
 * exited, so whoever goes by the outcome finds no git that still writes or holds the repository. What
 * git started, a hook or a helper, ends with it on Windows and in secure mode, where git has a session
 * of its own. In plain mode on POSIX git shares the terminal's session, so that a signing prompt
 * reaches the person, and what it started is left to end by itself.
 */
import { spawn } from 'node:child_process';
import { constants } from 'node:os';

import { requireTimerLimit } from '@robota-sdk/agent-core';
import { endProcessGroupOnProcessExit, withChildSession } from '@robota-sdk/agent-core/node';
import { killProcessTree } from '@robota-sdk/agent-os/process';

import type { ChildProcess } from 'node:child_process';
import type {
  IGitProcessPort,
  TGitProcessFailureReason,
  TGitProcessOutcome,
} from './git-process.js';

export const GIT_DEFAULT_TIMEOUT_MS = 120_000;
const BYTES_PER_KIB = 1024;
const OUTPUT_CAP_MIB = 16;
export const GIT_MAX_OUTPUT_BYTES = OUTPUT_CAP_MIB * BYTES_PER_KIB * BYTES_PER_KIB;
/** The shell convention for a signal-terminated child: 128 + the signal number. */
const SIGNAL_EXIT_BASE = 128;

/**
 * Variables that redirect a git child to ANOTHER repository. Git exports them into hooks, so a
 * `/git` run started from inside a hook (or from any process that inherited one) would otherwise
 * operate on the wrong tree. Identity and configuration variables are deliberately NOT here — the
 * user's `GIT_CONFIG_GLOBAL`, `GIT_AUTHOR_*`, `GPG_TTY`, `SSH_AUTH_SOCK` … are what make the commit
 * theirs.
 */
export const GIT_ENV_DENYLIST: readonly string[] = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_PREFIX',
  'GIT_NAMESPACE',
];

export interface ICreateGitProcessOptions {
  /** The executable to run; `git` on PATH by default. */
  executable?: string;
  /** The environment to derive the child's from; the live process environment by default. */
  env?: NodeJS.ProcessEnv;
}

/**
 * The child's environment: `source` minus the repository-redirecting variables, with the locale
 * forced to `C`. `isNotAGitRepositoryFailure` (and every other place this module's callers pattern-
 * match git's stderr text) depends on that text being English; git translates it under the host's
 * own `LANG`/`LC_ALL` otherwise, which would silently break that match on a non-English host.
 */
export function gitEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (!GIT_ENV_DENYLIST.includes(key)) env[key] = value;
  }
  env.LC_ALL = 'C';
  env.LANG = 'C';
  return env;
}

const ABORTED = 'the run was aborted before git finished';

function failed(reason: TGitProcessFailureReason, detail: string): TGitProcessOutcome {
  return { kind: 'failed', reason, detail };
}

/** How a git that ended by itself ended; one ended by a signal reports 128 + the signal number. */
function exited(child: ChildProcess, stdout: string, stderr: string): TGitProcessOutcome {
  const { exitCode, signalCode } = child;
  return {
    kind: 'exited',
    stdout,
    stderr,
    exitCode: exitCode ?? SIGNAL_EXIT_BASE + (signalCode ? constants.signals[signalCode] : 0),
  };
}

function notRun(executable: string, error: unknown): TGitProcessOutcome {
  const { code, message } = error as NodeJS.ErrnoException;
  return failed('not-found', `${executable} could not be run (${code ?? message})`);
}

/**
 * The production port: argv only, stdin closed, output capped, timeout bounded. git runs repository
 * configuration, so in secure mode it gets its own session (`withChildSession`).
 */
export function createGitProcess(options: ICreateGitProcessOptions = {}): IGitProcessPort {
  const executable = options.executable ?? 'git';
  return {
    async run(args, runOptions) {
      const { signal } = runOptions;
      const timeoutMs = requireTimerLimit(
        'timeoutMs',
        runOptions.timeoutMs ?? GIT_DEFAULT_TIMEOUT_MS,
      );
      const env = gitEnvironment(options.env ?? process.env);
      if (runOptions.indexFile !== undefined) env.GIT_INDEX_FILE = runOptions.indexFile;
      if (signal?.aborted) return failed('aborted', ABORTED);
      return new Promise<TGitProcessOutcome>((resolve) => {
        const spawnOptions = withChildSession({
          cwd: runOptions.cwd,
          env,
          stdio: 'pipe',
          windowsHide: true,
        });
        let child: ChildProcess;
        try {
          child = spawn(executable, [...args], spawnOptions);
        } catch (error) {
          resolve(notRun(executable, error));
          return;
        }
        // In a session of its own git leads a group, which ends with this process.
        const leadsGroup = 'detached' in spawnOptions;
        const forgetGroup =
          leadsGroup && child.pid !== undefined
            ? endProcessGroupOnProcessExit(child.pid)
            : (): void => undefined;
        const stdout: string[] = [];
        const stderr: string[] = [];
        let stopping = false;

        const settle = (outcome: TGitProcessOutcome): void => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          forgetGroup();
          resolve(outcome);
        };
        const stop = (reason: TGitProcessFailureReason, detail: string): void => {
          if (stopping) return;
          stopping = true;
          child.stdout?.destroy();
          child.stderr?.destroy();
          const stopped = (): void => settle(failed(reason, detail));
          killProcessTree(child, { processGroup: leadsGroup }).then(stopped, stopped);
        };
        const onAbort = (): void => stop('aborted', ABORTED);
        const timer = setTimeout(
          () => stop('timeout', `git did not finish within ${timeoutMs} ms and was stopped`),
          timeoutMs,
        );
        signal?.addEventListener('abort', onAbort, { once: true });

        const collect = (stream: ChildProcess['stdout'], parts: string[]): void => {
          let bytes = 0;
          stream?.setEncoding('utf8').on('data', (text: string) => {
            parts.push(text);
            bytes += Buffer.byteLength(text);
            if (bytes > GIT_MAX_OUTPUT_BYTES) {
              stop(
                'output-too-large',
                `git produced more than ${OUTPUT_CAP_MIB} MiB of output and was stopped`,
              );
            }
          });
        };
        collect(child.stdout, stdout);
        collect(child.stderr, stderr);
        // Closing stdin at once turns a read of it into EOF.
        child.stdin?.end();

        child.on('error', (error) => {
          // With a pid it is a signal that could not be sent, and the end of the stop decides.
          if (child.pid === undefined) settle(notRun(executable, error));
        });
        // The leader's id may be another process's once it is reaped, unless its group is being ended.
        child.on('exit', () => {
          if (!stopping) forgetGroup();
        });
        child.on('close', () => {
          if (!stopping) settle(exited(child, stdout.join(''), stderr.join('')));
        });
      });
    },
  };
}
