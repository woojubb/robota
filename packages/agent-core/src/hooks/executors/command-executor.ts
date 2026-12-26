/**
 * Command hook executor — executes shell commands with JSON input on stdin.
 *
 * Exit-code mapping:
 * - `0` → `allow`, stdout carried for the runner's response-protocol decode
 * - `2` → `deny`, stderr carried as the reason
 * - any other code → `error` / `nonzero-exit`
 * - killed by a signal (exit code `null`) → `error` / `nonzero-exit`, signal named in the reason
 * - deadline elapsed → `error` / `timeout`, once the process has ended or been sent SIGKILL
 * - the process never started, also because no timer holds its `timeout` → `error` / `spawn-failure`
 *
 * The last four are an `error` and not a verdict: a gate that reached none must not read as one
 * that approved.
 */

import { spawn } from 'node:child_process';

import { createBoundedOutput, type IBoundedOutput } from '../../utils/bounded-output.js';
import { endWithProcess, signalChildGroup, withChildSession } from '../../utils/child-session.js';
import { resolvePlatformShell } from '../../utils/platform-shell.js';
import { subprocessTraceEnvironment } from '../../utils/trace-context.js';
import { readHookTimeout } from '../hook-timeout.js';

import type { ISubprocessTraceEnv } from '../../interfaces/trace-context.js';
import type {
  ICommandHookDefinition,
  IHookInput,
  THookOutcome,
  IHookTypeExecutor,
} from '../types.js';

/** Default timeout in seconds — matches Claude Code's 600s default */
const DEFAULT_TIMEOUT_SECONDS = 600;
/** How long a timed-out hook may take to end on SIGTERM before SIGKILL ends it. */
const KILL_GRACE_MS = 2000;
/** Most bytes retained per hook stream (stdout head, stderr tail). */
const MAX_HOOK_OUTPUT_BYTES = 1_000_000;

/**
 * Attach the output collectors and feed the hook input to stdin.
 *
 * Separated from `execute` so the promise body reads as the three things that can settle it —
 * timeout, close, spawn error — rather than as stream plumbing interleaved with them. The
 * `settled` guard those three share is the invariant worth keeping visible in one place.
 */
function wireChildIo(
  child: ReturnType<typeof spawn>,
  inputJson: string,
): { stdoutOutput: IBoundedOutput; stderrOutput: IBoundedOutput } {
  // Bounded while reading; a hook that floods stdout cannot grow the parent's memory.
  const stdoutOutput = createBoundedOutput({ maxBytes: MAX_HOOK_OUTPUT_BYTES });
  const stderrOutput = createBoundedOutput({ maxBytes: MAX_HOOK_OUTPUT_BYTES, retain: 'tail' });
  child.stdout?.on('data', (chunk: Buffer) => stdoutOutput.append(chunk));
  child.stderr?.on('data', (chunk: Buffer) => stderrOutput.append(chunk));
  child.stdin?.on('error', () => {
    // EPIPE: child closed stdin before we finished writing — safe to ignore
  });
  child.stdin?.write(inputJson);
  child.stdin?.end();
  return { stdoutOutput, stderrOutput };
}

/**
 * How a finished process maps onto an outcome — a pure function of what the process reported.
 *
 * Extracted from `execute` because it is the part that carries the contract: `execute` owns spawning
 * and settling exactly once, this owns what the result MEANS, and the two change for different
 * reasons.
 */
export function outcomeOfExit(
  code: number | null,
  signal: NodeJS.Signals | null,
  stdout: string,
  stderr: string,
): THookOutcome {
  if (code === 0) return { outcome: 'allow', source: 'command', stdout };
  if (code === 2) {
    return { outcome: 'deny', source: 'command', reason: stderr.trim() || 'Blocked by hook' };
  }
  const detail = stderr.trim() ? `: ${stderr.trim()}` : '';
  return {
    outcome: 'error',
    source: 'command',
    kind: 'nonzero-exit',
    // `code === null` means a signal ended it. That is not an exit code and must not be read as
    // one — `code ?? 1` would make a SIGKILLed hook indistinguishable from one that exited 1.
    reason:
      code === null
        ? `Hook terminated by signal ${signal ?? 'unknown'}${detail}`
        : `Hook exited ${code}${detail}`,
  };
}

export class CommandExecutor implements IHookTypeExecutor {
  readonly type = 'command' as const;

  constructor(private readonly shellExecutable?: string) {}

  /**
   * `traceEnv` is the prompt's trace for this child, handed separately so it never reaches the
   * stdin JSON. The child sees `process.env`, then ConversationAgent's value, then the hook's own `env`; a hook
   * that sets its own `TRACEPARENT` wins and gets the ambient environment unchanged.
   */
  execute(
    definition: ICommandHookDefinition,
    input: IHookInput,
    traceEnv?: ISubprocessTraceEnv,
  ): Promise<THookOutcome> {
    const timeoutSeconds = definition.timeout ?? DEFAULT_TIMEOUT_SECONDS;
    const timeoutMs = readHookTimeout('command', timeoutSeconds);
    if (typeof timeoutMs !== 'number') return Promise.resolve(timeoutMs);
    const inputJson = JSON.stringify(input);

    return new Promise<THookOutcome>((resolve) => {
      let settled = false;
      const shell = resolvePlatformShell({ executable: this.shellExecutable });
      // A hook is a configured program: in secure mode it gets its own session, so it cannot reach the
      // owner's terminal, and its group ends with this process.
      const child = endWithProcess(
        spawn(
          shell.command,
          shell.commandArgs(definition.command),
          withChildSession({
            cwd: input.cwd,
            env: subprocessTraceEnvironment(process.env, traceEnv, input.env),
          }),
        ),
      );
      const { stdoutOutput, stderrOutput } = wireChildIo(child, inputJson);
      const exited = new Promise<void>((onExit) => child.once('exit', () => onExit()));

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        // Settles only once the process has ended or been sent the signal it cannot refuse: whoever
        // waits for the hook may end this process next, or remove the directory the hook works in.
        const timedOut = (): void =>
          resolve({
            outcome: 'error',
            source: 'command',
            kind: 'timeout',
            reason: `Hook timed out after ${timeoutSeconds}s`,
          });
        const grace = setTimeout(() => {
          signalChildGroup(child, 'SIGKILL');
          timedOut();
        }, KILL_GRACE_MS);
        void exited.then(() => {
          clearTimeout(grace);
          timedOut();
        });
        // In its own session the hook leads a group; ending only the shell would leave what it
        // started with nothing to end it.
        signalChildGroup(child, 'SIGTERM');
      }, timeoutMs);

      child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(outcomeOfExit(code, signal, stdoutOutput.toString(), stderrOutput.toString()));
      });

      child.on('error', (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          outcome: 'error',
          source: 'command',
          kind: 'spawn-failure',
          reason: err.message,
        });
      });
    });
  }
}
