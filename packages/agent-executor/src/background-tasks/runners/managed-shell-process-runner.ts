import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

import { requireTimerLimit } from '@robota-sdk/agent-core';
import { endWithProcess, withChildSession } from '@robota-sdk/agent-core/node';
import { DEFAULT_KILL_GRACE_MS, killProcessTree } from '@robota-sdk/agent-os/process';

import {
  appendPrefixedLogLines,
  createLimitedOutputCapture,
  createLogLineAssembler,
  createStreamingTaskLogPage,
  type ILimitedOutputCapture,
  type ILogLineAssembler,
} from '../log-pages.js';
import {
  BackgroundTaskError,
  type IBackgroundTaskHandle,
  type IBackgroundTaskInput,
  type IBackgroundTaskLogCursor,
  type IBackgroundTaskLogPage,
  type IBackgroundTaskResult,
  type IBackgroundTaskRunner,
  type IBackgroundTaskStart,
  type IProcessBackgroundTaskRequest,
  type TBackgroundTaskRunnerEvent,
} from '../types.js';
import { createLineWakeMatcher, type ILineWakeMatcher } from './line-wake-matcher.js';
import { resolveBackgroundTaskShellCommand } from './shell-command-resolution.js';

const DEFAULT_OUTPUT_LIMIT_BYTES = 30_000;

/** POSIX children are spawned detached so a process-group kill reaps grandchildren. */
const SPAWN_DETACHED = process.platform !== 'win32';

export interface IManagedShellProcessRunnerOptions {
  /**
   * Milliseconds a process tree gets to end by itself before it is killed, from 1 to 2147483647; the
   * runner is not made with any other value. Default: 2000.
   */
  killGraceMs?: number;
  shellExecutable?: string;
}

interface IProcessTaskRuntime {
  taskId: string;
  request: IProcessBackgroundTaskRequest;
  child: ChildProcessWithoutNullStreams;
  logs: string[];
  stdout: ILogLineAssembler;
  stderr: ILogLineAssembler;
  capture: ILimitedOutputCapture;
  killGraceMs: number;
  /** Present when the process is a monitor (matchPattern + agentInstruction set). */
  wakeMatcher?: ILineWakeMatcher;
}

/** Build a line→wake matcher when the request configures monitoring. */
function createWakeMatcher(
  request: IProcessBackgroundTaskRequest,
  emit: ((event: TBackgroundTaskRunnerEvent) => void) | undefined,
): ILineWakeMatcher | undefined {
  if (request.matchPattern === undefined || request.agentInstruction === undefined || !emit) {
    return undefined;
  }
  return createLineWakeMatcher({
    matchPattern: request.matchPattern,
    agentInstruction: request.agentInstruction,
    emit: (instruction) => emit({ type: 'background_task_waking', instruction }),
  });
}

function sendInput(child: ChildProcessWithoutNullStreams, input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      child.stdin.off('error', onError);
      reject(error);
    };
    child.stdin.once('error', onError);
    child.stdin.end(input, () => {
      child.stdin.off('error', onError);
      resolve();
    });
  });
}

export function createManagedShellProcessRunner(
  options: IManagedShellProcessRunnerOptions = {},
): IBackgroundTaskRunner<'process'> {
  const killGraceMs = requireTimerLimit(
    'killGraceMs',
    options.killGraceMs ?? DEFAULT_KILL_GRACE_MS,
  );

  return {
    kind: 'process',
    start(task: IBackgroundTaskStart<'process'>): IBackgroundTaskHandle<'process'> {
      if (task.request.kind !== 'process') {
        throw new BackgroundTaskError('runner', `Invalid process task kind: ${task.request.kind}`);
      }
      return startProcessTask(
        task.taskId,
        task.request,
        killGraceMs,
        task.emit,
        options.shellExecutable,
      );
    },
  };
}

function startProcessTask(
  taskId: string,
  request: IProcessBackgroundTaskRequest,
  killGraceMs: number,
  emit: ((event: TBackgroundTaskRunnerEvent) => void) | undefined,
  shellExecutable: string | undefined,
): IBackgroundTaskHandle<'process'> {
  const shell = resolveBackgroundTaskShellCommand(request, { executable: shellExecutable });
  const wakeMatcher = createWakeMatcher(request, emit);
  const logs: string[] = [];
  const runtime: IProcessTaskRuntime = {
    taskId,
    request,
    // Already its own session on POSIX; in secure mode it also ends with this process, since the
    // terminal's hangup no longer reaches it and nothing else would.
    child: endWithProcess(
      spawn(
        shell.executable,
        shell.args,
        withChildSession({
          cwd: request.cwd,
          env: { ...process.env, ...(request.env ?? {}) },
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: SPAWN_DETACHED,
        }),
      ),
    ),
    logs,
    stdout: createLogLineAssembler(logs, 'stdout'),
    stderr: createLogLineAssembler(logs, 'stderr'),
    capture: createLimitedOutputCapture({
      limitBytes: request.outputLimitBytes ?? DEFAULT_OUTPUT_LIMIT_BYTES,
    }),
    killGraceMs,
    ...(wakeMatcher ? { wakeMatcher } : {}),
  };
  const result = createProcessResult(runtime);
  return createProcessHandle(runtime, result);
}

function createProcessResult(
  runtime: IProcessTaskRuntime,
): Promise<IBackgroundTaskResult<'process'>> {
  let settled = false;
  return new Promise<IBackgroundTaskResult<'process'>>((resolve, reject) => {
    const timeoutTimer = runtime.request.timeoutMs
      ? setTimeout(() => {
          appendPrefixedLogLines(
            runtime.logs,
            'system',
            `timed out after ${runtime.request.timeoutMs}ms`,
          );
          // Escalate SIGTERM→grace→SIGKILL over the process group (reaps grandchildren)
          // instead of a bare SIGTERM. Fire-and-forget: reject the result now, escalate in background.
          void killProcessTree(runtime.child, {
            processGroup: SPAWN_DETACHED,
            graceMs: runtime.killGraceMs,
          });
          rejectOnceLocal(new BackgroundTaskError('timeout', 'Background process timed out'));
        }, runtime.request.timeoutMs)
      : undefined;

    function clearTimers(): void {
      if (timeoutTimer) clearTimeout(timeoutTimer);
    }

    function resolveOnce(exitCode: number | undefined, signalCode: string | undefined): void {
      if (settled) return;
      settled = true;
      clearTimers();
      resolve({
        taskId: runtime.taskId,
        kind: 'process',
        output: runtime.capture.getOutput(),
        exitCode,
        signalCode,
      });
    }

    function rejectOnceLocal(error: BackgroundTaskError): void {
      if (settled) return;
      settled = true;
      clearTimers();
      reject(error);
    }

    attachOutputListeners(runtime);
    runtime.child.on('error', (error) => {
      flushOutput(runtime);
      appendPrefixedLogLines(runtime.logs, 'system', error.message);
      rejectOnceLocal(new BackgroundTaskError('process', error.message));
    });
    runtime.child.on('close', (code, signal) => {
      flushOutput(runtime);
      resolveOnce(code ?? undefined, signal ?? undefined);
    });

    // The initial write must have an error listener (an EPIPE here would otherwise
    // throw unhandled); sendInput attaches one and ends stdin. With no initial stdin we leave
    // the pipe OPEN — this runner streams interactive input via handle.send(); closing it here
    // would break processes (e.g. `cat`) that read stdin after start.
    if (runtime.request.stdin !== undefined) {
      sendInput(runtime.child, runtime.request.stdin).catch((error: Error) => {
        appendPrefixedLogLines(runtime.logs, 'system', `stdin write failed: ${error.message}`);
      });
    }
  });
}

function createProcessHandle(
  runtime: IProcessTaskRuntime,
  result: Promise<IBackgroundTaskResult<'process'>>,
): IBackgroundTaskHandle<'process'> {
  return {
    taskId: runtime.taskId,
    ...(runtime.child.pid !== undefined ? { pid: runtime.child.pid } : {}),
    result,
    cancel: async (reason?: string) => {
      await cancelProcess(runtime, reason);
    },
    send: async (input: IBackgroundTaskInput) => {
      if (!input.stdin) return;
      await sendInput(runtime.child, input.stdin);
    },
    readLog: (cursor?: IBackgroundTaskLogCursor) =>
      Promise.resolve(readProcessLog(runtime, cursor)),
  };
}

function attachOutputListeners(runtime: IProcessTaskRuntime): void {
  runtime.child.stdout.on('data', (chunk: Buffer) => {
    recordOutput(runtime, runtime.stdout.push(chunk));
  });
  runtime.child.stderr.on('data', (chunk: Buffer) => {
    recordOutput(runtime, runtime.stderr.push(chunk));
  });
}

function flushOutput(runtime: IProcessTaskRuntime): void {
  recordOutput(runtime, runtime.stdout.flush());
  recordOutput(runtime, runtime.stderr.flush());
}

function recordOutput(runtime: IProcessTaskRuntime, text: string): void {
  runtime.capture.appendOutput(text);
  runtime.wakeMatcher?.push(text);
}

async function cancelProcess(runtime: IProcessTaskRuntime, reason?: string): Promise<void> {
  appendPrefixedLogLines(
    runtime.logs,
    'system',
    reason ? `cancel requested: ${reason}` : 'cancel requested',
  );
  // SIGTERM→grace→SIGKILL over the process group, settling on the real exit event —
  // replaces the `child.killed` dead-guard (which only means "a signal was delivered", not
  // "process is dead"). Awaiting means the handle's cancel() resolves once the tree is truly gone.
  await killProcessTree(runtime.child, {
    processGroup: SPAWN_DETACHED,
    graceMs: runtime.killGraceMs,
  });
}

function readProcessLog(
  runtime: IProcessTaskRuntime,
  cursor?: IBackgroundTaskLogCursor,
): IBackgroundTaskLogPage {
  return createStreamingTaskLogPage(
    runtime.taskId,
    runtime.logs,
    [runtime.stdout, runtime.stderr],
    cursor,
  );
}
