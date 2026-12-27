/**
 * ShellTool — execute a host shell command via child_process.spawn.
 *
 * Cross-platform: the shell is resolved per OS through `resolvePlatformShell()` (POSIX `sh`/`bash`,
 * Windows PowerShell). The tool name is `Shell` and its description is built dynamically from the
 * resolved shell so the model is told the active shell/OS and writes the right syntax.
 *
 * Returns an IToolInvocationResult JSON string. A non-zero exit is returned as success:true with
 * exitCode set (the command ran, it just exited non-zero — the LLM decides what to do with that).
 *
 * ## Why `workingDirectory` is NOT path-contained (a deliberate decision, not an omission)
 *
 * `Read`/`Write`/`Edit` are contained by `checkPathWithinCwd`, and the same guard covers `Glob`
 * and `Grep`. This tool is deliberately excluded, and the reason is what the tool IS: it runs an
 * arbitrary command in a shell. A guard on `cwd` is undone by the first `cd ..` — or by an absolute
 * path in the command itself — so it would constrain nothing an attacker-controlled command cannot
 * trivially step around, while LOOKING like a boundary in the code and in review.
 *
 * That appearance is the actual hazard. The lesson is "'the guard is still there' is not a
 * verdict": a check that reads as containment but is not one is worse than no check, because the next
 * reviewer stops asking. The real boundary for this tool is the permission layer (every invocation is
 * permission-gated at call time) and the sandbox seam below — which is why
 * `js/indirect-command-line-injection` at the spawn site is a false positive on those same grounds.
 *
 * What the containment root DOES do here: it supplies the DEFAULT working directory. Binding a tool
 * to a session root and then silently running its commands in `process.cwd()` was a real defect — an
 * assembly that scoped its file tools to a workspace still ran `Shell` wherever the host process
 * happened to be started.
 */

import { spawn } from 'node:child_process';

import { createBoundedOutput, subprocessTraceEnvironment } from '@robota-sdk/agent-core';
import { resolvePlatformShell, withChildSession } from '@robota-sdk/agent-core/node';
import { killProcessTree } from '@robota-sdk/agent-os/process';
import { z } from 'zod';

/** POSIX children are spawned detached so a process-group kill reaps grandchildren. */
const SPAWN_DETACHED = process.platform !== 'win32';

import { buildShellToolDescription } from './shell-tool-description.js';
import { createZodFunctionTool } from '../implementations/function-tool';

import type { ISandboxBuiltinToolOptions } from './tool-options.js';
import type { ICommandInvocation, ISandboxToolOptions } from '../sandbox/types.js';
import type { IToolInvocationResult } from '../types/tool-result.js';
import type { FunctionTool, ISubprocessTraceEnv } from '@robota-sdk/agent-core';
import type { IPlatformShell } from '@robota-sdk/agent-core/node';

// Defining a tool and telling the permission system what it does arrive together.
import '../tool-permission-profiles.js';

const DEFAULT_TIMEOUT_MS = 120_000; // 2 minutes
/** Most bytes retained per stream while the child runs (head); the rest is dropped. */
const MAX_CAPTURED_OUTPUT_BYTES = 2_000_000;
// The wrapper is the detached group's leader, so its group ID cannot be reused while it watches the
// owner pipe. EOF proves owner death without a PID lookup: its background watcher then tells the leader,
// signals that same owned group and escalates, and the leader stays until the group has been reaped.
// A SIGTERM without that word comes from a living owner, or from the command itself, and asks only the
// command to end: the leader outlives it to pass on how the command ended, then leaves at once with its
// watcher, so an owner that waits for the group to be empty waits no longer than the command takes.
const ownerWatchdog = (ownerFd: number): string =>
  "owner_gone=0; trap 'signalled=1' TERM; trap 'signalled=1; owner_gone=1' USR1; " +
  '(trap "" TERM; while IFS= read -r line; do :; done; kill -USR1 "$$" 2>/dev/null; ' +
  `kill -TERM "-$$" 2>/dev/null; sleep 2; kill -KILL "-$$" 2>/dev/null) <&${ownerFd} >/dev/null 2>&1 & watcher=$!; ` +
  '(trap - TERM USR1; exec "$@" </dev/null) & command=$!; ' +
  // A trapped signal cuts `wait` short, so the command is waited for again.
  'while signalled=0; wait "$command"; status=$?; [ "$signalled" -eq 1 ]; do :; done; ' +
  // A shell reports a job it finds killed; that is no output of the command.
  'exec 2>/dev/null; if [ "$owner_gone" -eq 0 ]; then kill -KILL "$watcher"; fi; ' +
  'wait "$watcher"; exit "$status"';

// The group's leader leaves with the command, so while a command is being stopped nothing in the group
// watches for this process's death any more, and a member that ignores SIGTERM is this process's alone
// to kill. This guard takes over: told that the group has ended it leaves, and an input that ends
// without that word means the owner died within the grace.
const STOP_GUARD =
  'IFS= read -r ended || { kill -0 "-$1" && sleep 2 && kill -KILL "-$1"; } 2>/dev/null';

/** Guards the stop of the group `groupId`; the returned function says that it has ended. */
function guardStop(groupId: number): () => void {
  try {
    const guard = spawn('/bin/sh', ['-c', STOP_GUARD, 'shell-stop-guard', String(groupId)], {
      detached: true,
      cwd: '/',
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    guard.on('error', () => undefined);
    guard.stdin.on('error', () => undefined);
    guard.unref();
    return () => void guard.stdin.end('ended\n');
  } catch {
    // allow-fallback: a process that can start no other must still stop the command; it then does so without a guard
    return () => undefined;
  }
}

const ShellSchema = z.object({
  command: z.string().describe('The shell command to execute'),
  timeout: z
    .number()
    .optional()
    .describe('Optional timeout in milliseconds (max 600000). Default is 120000 (2 minutes)'),
  workingDirectory: z
    .string()
    .optional()
    .describe('Working directory for the command. Defaults to the current working directory'),
});

type TShellArgs = z.infer<typeof ShellSchema>;

/** Run a shell command through the sandbox client, surfacing failures as a structured result. */
async function runInSandbox(
  command: string,
  timeout: number,
  workingDirectory: string | undefined,
  options: ISandboxToolOptions,
): Promise<string> {
  try {
    const sandboxResult = await options.sandboxClient!.run(command, {
      timeoutMs: timeout,
      workingDirectory,
    });
    const output = sandboxResult.stderr
      ? `${sandboxResult.stdout}\nstderr:\n${sandboxResult.stderr}`
      : sandboxResult.stdout;
    const result: IToolInvocationResult = {
      success: true,
      output,
      exitCode: sandboxResult.exitCode,
    };
    return JSON.stringify(result);
  } catch (err) {
    // allow-fallback: tool-result contract reports a failed run as success:false + error (faithful surfacing of a terminal failure, not silent recovery)
    const result: IToolInvocationResult = {
      success: false,
      output: '',
      error: err instanceof Error ? err.message : String(err),
    };
    return JSON.stringify(result);
  }
}

/**
 * Run a shell command and return stdout + stderr.
 * Resolves with the IToolInvocationResult JSON string.
 */
async function runShell(
  args: TShellArgs,
  options: ISandboxToolOptions,
  shell: IPlatformShell,
  signal?: AbortSignal,
  traceEnv?: ISubprocessTraceEnv,
  sessionId?: string,
): Promise<string> {
  const { command, timeout: rawTimeout = DEFAULT_TIMEOUT_MS, workingDirectory } = args;
  const timeout = Math.min(rawTimeout, 600_000);
  // The configured root is the DEFAULT working directory (see the file header for why it is
  // not a boundary). Without this, an assembly that scoped its file tools to a workspace still ran
  // every shell command in whatever directory the host process was started in.
  //
  // There is no third `?? process.cwd()` link in this chain. `options.cwd` is required,
  // so that link would be unreachable — and an unreachable fallback still reads as a supported one, which
  // is how the ambient-root habit spreads. A caller that means the process directory says so.
  const effectiveCwd = workingDirectory ?? options.cwd;
  if (effectiveCwd === undefined) {
    // Only reachable from a caller that skipped the type — `options.cwd` is required. Refusing beats
    // letting `spawn` silently inherit the process directory, which was the last ambient root in this
    // package and the one contract violation that produced no message at all.
    return JSON.stringify({
      success: false,
      output: '',
      error:
        'Shell tool has no working directory: it was constructed without a `cwd`. This ' +
        'is an assembly bug — the tool would otherwise run in whatever directory the host process ' +
        'was started in.',
    });
  }
  // A client that confines a host process in place (`wrapCommand`) keeps the host path below, so
  // timeouts, cancellation, output limits and process-group kill stay this tool's.
  if (options.sandboxClient && options.sandboxClient.wrapCommand === undefined) {
    return runInSandbox(command, timeout, workingDirectory ?? options.cwd, options);
  }
  const hostInvocation: ICommandInvocation = {
    command: shell.command,
    args: shell.commandArgs(command),
    cwd: effectiveCwd,
    ...(sessionId !== undefined ? { sessionId } : {}),
  };
  const invocation =
    options.sandboxClient?.wrapCommand?.(hostInvocation, command) ?? hostInvocation;

  // The invocation's clean-up runs exactly once on every path out — the close below, the end of a
  // command this tool stopped, a spawn that throws, or an abort before start — and never throws into
  // the host.
  let released = false;
  const release = (output = ''): string | undefined => {
    if (released) return undefined;
    released = true;
    try {
      return invocation.afterExit?.(output);
    } catch (error) {
      // allow-fallback: a sandbox's clean-up must never take the host down; it is reported
      return `[sandbox] clean-up failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  };

  if (signal?.aborted) {
    release();
    return JSON.stringify({ success: false, output: '', error: 'Aborted before start' });
  }

  return new Promise<string>((resolve) => {
    // Memory is bounded WHILE the child writes, not capped after a ten-minute buffer.
    const stdoutOutput = createBoundedOutput({ maxBytes: MAX_CAPTURED_OUTPUT_BYTES });
    const stderrOutput = createBoundedOutput({ maxBytes: MAX_CAPTURED_OUTPUT_BYTES });

    let stopping = false;
    let settled = false;

    let child: ReturnType<typeof spawn>;
    const ownerFd = 3 + (invocation.inputDescriptors?.length ?? 0);
    try {
      child = spawn(
        SPAWN_DETACHED ? '/bin/sh' : invocation.command,
        SPAWN_DETACHED
          ? ['-c', ownerWatchdog(ownerFd), 'shell-owner-watchdog', invocation.command, ...invocation.args]
          : [...invocation.args],
        // Already its own session on POSIX in both modes; its watchdog ends the group when this
        // process dies, so it is not also registered to end with the process.
        withChildSession({
        cwd: invocation.cwd,
        // A fresh copy carrying this call's trace when the host enabled it; `process.env` itself is
        // never modified, so no other child can inherit the value.
        env:
          traceEnv === undefined ? process.env : subprocessTraceEnvironment(process.env, traceEnv),
        // Descriptors 3, 4, … carry what the invocation hands the process (a sandbox's seccomp filter).
        stdio: [
          'pipe',
          'pipe',
          'pipe',
          ...(invocation.inputDescriptors ?? []).map(() => 'pipe' as const),
          ...(SPAWN_DETACHED ? ['pipe' as const] : []),
        ],
        detached: SPAWN_DETACHED,
        }),
      );
    } catch (error) {
      const note = release();
      const message = error instanceof Error ? error.message : String(error);
      resolve(
        JSON.stringify({
          success: false,
          output: note ?? '',
          error: message,
        } satisfies IToolInvocationResult),
      );
      return;
    }
    const ownerPipe = SPAWN_DETACHED ? child.stdio[ownerFd] as NodeJS.WritableStream : undefined;
    ownerPipe?.on('error', () => undefined);
    (invocation.inputDescriptors ?? []).forEach((data, index) => {
      const stream = child.stdio[index + 3] as NodeJS.WritableStream | null;
      // The wrapper may exit before reading it (bwrap refusing a mount); its exit status and stderr
      // report that, and an unhandled pipe error must not take the host down.
      stream?.on('error', () => undefined);
      stream?.end(Buffer.from(data));
    });

    // The extra POSIX descriptor stays open until completion; EOF after owner death wakes its
    // watcher. The actual command receives /dev/null, so stdin readers still terminate promptly.
    child.stdin?.end();

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutOutput.append(chunk);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrOutput.append(chunk);
    });

    const timer = setTimeout(() => stop(`Command timed out after ${timeout}ms`), timeout);

    /**
     * Ends the command and settles once nothing of it runs any more. A settled call is what a turn, a
     * shutdown and whoever removes the workspace go by, so none of them may find a process of it that
     * still writes. The price is that a command which ignores SIGTERM is reported only after the kill
     * grace, which bounds the wait.
     */
    function stop(error: string): void {
      if (settled || stopping) return;
      stopping = true;
      clearTimeout(timer);
      const stopped =
        SPAWN_DETACHED && child.pid !== undefined ? guardStop(child.pid) : (): void => undefined;
      const ended = (): void => {
        stopped();
        release(combinedOutput());
        settle({ success: false, output: stdoutOutput.toString(), error });
      };
      // The whole process group (SIGTERM → grace → SIGKILL), so grandchildren are reaped too.
      killProcessTree(child, { processGroup: SPAWN_DETACHED }).then(ended, ended);
    }

    function combinedOutput(): string {
      const stdout = stdoutOutput.toString();
      const stderr = stderrOutput.toString();
      return stderr ? `${stdout}\nstderr:\n${stderr}` : stdout;
    }

    function settle(result: IToolInvocationResult): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(JSON.stringify(result));
    }

    // The run-scoped signal must terminate the underlying work — completing
    // silently after an abort is a cancellation-contract violation.
    function onAbort(): void {
      stop('Aborted');
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err: Error) => {
      // Only a process that never started is over here; a failed kill leaves it running, and the end
      // of the kill, or its close, releases it.
      if (child.pid === undefined) release();
      else if (stopping) return;
      settle({
        success: false,
        output: '',
        error: err.message,
      });
    });

    child.on('close', (code: number | null, killedBy: NodeJS.Signals | null) => {
      child.stdin?.end();
      ownerPipe?.end();
      // What the command left in its group may still run: the end of the kill settles the call.
      if (stopping) return;
      const combined = combinedOutput();
      const note = release(combined);
      const output = note === undefined ? combined : `${combined}\n${note}`;
      if (code === null) {
        // Killed from outside (out of memory, a kill of its group): it has no exit code, and must
        // not read as one that ended well.
        settle({ success: false, output, error: `Command was terminated by ${killedBy ?? 'a signal'}` });
        return;
      }

      settle({
        success: true,
        output,
        exitCode: code,
      });
    });
  });
}

/** Options for the shell tool factories (sandbox + description seam + routing-hint derivation). */
export interface IShellToolOptions extends ISandboxBuiltinToolOptions {
  /** Host-selected executable; absence uses the neutral platform/SHELL default. */
  shellExecutable?: string;
  /**
   * Registered names of the sibling tools available in this assembly. When provided,
   * the default description's dedicated-tool routing hints are restricted to this set; when
   * omitted, the full default hint set is used. Ignored when `description` overrides the text.
   */
  availableTools?: readonly string[];
}

/**
 * Build a host-shell command tool under a given registered name. Both `Shell` and the
 * model-familiar `Bash` are registered as aliases of this one OS-aware implementation:
 * the shell is resolved per OS and the description names the active shell so the
 * model writes the right syntax regardless of which alias it calls.
 */
function createHostShellTool(name: string, options: IShellToolOptions): FunctionTool {
  const shell = resolvePlatformShell({ executable: options.shellExecutable });
  const tool = createZodFunctionTool(
    name,
    options.description ?? buildShellToolDescription(shell, options.availableTools),
    ShellSchema,
    async (params, context) => {
      return runShell(params, options, shell, context?.signal, context?.shellTraceEnv, context?.sessionId);
    },
    { resultMode: 'invocation-json' },
  );
  // Without a product description, the text states the confinement in force at each model request,
  // so a `/sandbox` change reaches the next request. A product description is kept verbatim.
  if (options.description === undefined && options.sandboxClient?.describeConfinement !== undefined) {
    const client = options.sandboxClient;
    Object.defineProperty(tool.schema, 'description', {
      enumerable: true,
      get: () =>
        buildShellToolDescription(shell, options.availableTools, client.describeConfinement!()),
    });
  }
  return tool;
}

/**
 * Create a `Shell` tool instance — register with the agent tools registry.
 * The description is resolved at creation time for the host's active shell.
 */
export function createShellTool(options: IShellToolOptions): FunctionTool {
  return createHostShellTool('Shell', options);
}

/**
 * Create a `Bash` tool instance — the model-familiar alias of the same OS-aware shell tool.
 */
export function createBashTool(options: IShellToolOptions): FunctionTool {
  return createHostShellTool('Bash', options);
}
