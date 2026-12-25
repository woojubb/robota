import { spawnSync } from 'node:child_process';
import { getPriority } from 'node:os';

import type { ChildProcess } from 'node:child_process';

/** Shared grace window (ms) between the initial signal and the forced SIGKILL. */
export const DEFAULT_KILL_GRACE_MS = 2000;

/** Options for {@link killProcessTree}. */
export interface IKillProcessOptions {
  /** Grace window before escalating to SIGKILL. Defaults to {@link DEFAULT_KILL_GRACE_MS}. */
  graceMs?: number;
  /** Initial signal to send. Defaults to `SIGTERM`. */
  signal?: NodeJS.Signals;
  /**
   * Kill the child's whole process group, not just the direct child, and keep ending the group
   * after the direct child is gone: members that outlive it or ignore the signal are signalled
   * and, once the grace passes, killed. Pass it only when the child was spawned with
   * `detached: true` on POSIX, so its pid is its own group id; a child that shares its parent's
   * group has no group of its own to end. Without this a shell child's grandchildren survive the
   * SIGTERM (the grandchild-survival regression). No effect on Windows, where the tree always ends.
   */
  processGroup?: boolean;
  /**
   * Optional graceful step run before any signal — e.g. an IPC `{ type: 'cancel' }` message for
   * a forked worker. A throwing/rejecting pre-kill is swallowed; escalation still runs.
   */
  preKill?: () => void | Promise<void>;
}

const isWindows = process.platform === 'win32';

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

/** Send a signal to the child (or its group on POSIX), swallowing ESRCH for an already-dead target. */
function signalChild(child: ChildProcess, signal: NodeJS.Signals, processGroup: boolean): void {
  if (processGroup && !isWindows && typeof child.pid === 'number') {
    try {
      // Negative pid targets the whole process group (child must have been spawned detached).
      process.kill(-child.pid, signal);
      return;
    } catch {
      // allow-fallback: group gone or not a leader — fall through to direct-child signal; ESRCH on a dead target is by design
    }
  }
  try {
    child.kill(signal);
  } catch {
    // allow-fallback: signalling an already-exited child throws ESRCH — the terminal-safe no-op we want
  }
}

/**
 * Force-kill the child tree: POSIX process-group SIGKILL, Windows `taskkill /T /F`. Returns the pids
 * of the descendants taskkill was ending when it returned; it does not wait for them.
 */
function forceKill(child: ChildProcess, processGroup: boolean): readonly number[] {
  if (isWindows && typeof child.pid === 'number') {
    // node cannot kill a Windows process tree; taskkill /T terminates the whole tree.
    const result = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error) {
      // Without taskkill the direct child is all that can still be ended.
      signalChild(child, 'SIGKILL', false);
      return [];
    }
    // Whatever its language, it writes the pid of each process of the tree and of that one's parent.
    const named = new Set(`${result.stdout}${result.stderr}`.match(/\d+/g)?.map(Number));
    named.delete(child.pid);
    named.delete(process.pid);
    return [...named];
  }
  signalChild(child, 'SIGKILL', processGroup);
  return [];
}

/**
 * Whether a process still exists. On Windows signal 0 reports an ending process gone while it still
 * holds its working directory; its priority can be read until it has let go of everything.
 */
function processExists(pid: number): boolean {
  try {
    getPriority(pid);
    return true;
  } catch (error) {
    return (error as { info?: { code?: string } }).info?.code !== 'ESRCH';
  }
}

/** Settle window (ms) after the forced kill for the system to remove what it ended. */
const SETTLE_MS = 1000;
const POLL_MS = 10;

/** Whether the process group still has a member. ESRCH means empty; EPERM means one exists. */
function groupExists(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal);
  } catch {
    // allow-fallback: the group emptied between the probe and the signal (ESRCH), or a member is not ours to signal (EPERM); either way polling decides
  }
}

/**
 * Resolves once `done()` holds or `ms` have passed, polling on a short interval. These timers
 * deliberately keep the event loop alive while group members remain (bounded by the grace plus the
 * settle), unlike the unref'd grace timer.
 */
function waitUntil(done: () => boolean, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const deadline = Date.now() + ms;
    const check = (): void => {
      if (done() || Date.now() >= deadline) resolve();
      else setTimeout(check, POLL_MS);
    };
    check();
  });
}

/**
 * Ends what is left of the group once its leader is gone: signal it, wait until `deadline`, then
 * SIGKILL and wait briefly for it to empty. Never rejects; does nothing where there are no groups.
 */
async function endRemainingGroup(
  pgid: number | undefined,
  signal: NodeJS.Signals,
  deadline: number,
): Promise<void> {
  if (isWindows || pgid === undefined || !groupExists(pgid)) return;
  signalGroup(pgid, signal);
  await waitUntil(() => !groupExists(pgid), Math.max(0, deadline - Date.now()));
  if (!groupExists(pgid)) return;
  signalGroup(pgid, 'SIGKILL');
  await waitUntil(() => !groupExists(pgid), SETTLE_MS);
}

/**
 * Terminate a spawned `ChildProcess` and its descendants, escalating SIGTERM → grace → SIGKILL,
 * and resolve only once the process has actually exited (SPEC § Termination contract).
 *
 * Settling on the real `exit` event — never synchronously, never on the misleading `child.killed`
 * flag — lets a caller safely run follow-up cleanup (temp-dir removal, worktree teardown) knowing
 * the tree is gone. With `processGroup` it also resolves only once the group is empty, even when the
 * direct child exited first, and on Windows only once the tree it ended is gone; either wait is over
 * when the bounded settle after the forced kill has passed.
 *
 * @throws if the child was never spawned (no `pid` and no exit state) — a programming error.
 */
export async function killProcessTree(
  child: ChildProcess,
  options: IKillProcessOptions = {},
): Promise<void> {
  const graceMs = options.graceMs ?? DEFAULT_KILL_GRACE_MS;
  const signal = options.signal ?? 'SIGTERM';
  const processGroup = options.processGroup ?? false;

  // Counted from the first signal, so a slow pre-kill step does not eat the group's grace.
  let deadline = Date.now() + graceMs;
  const endGroup = (): Promise<void> =>
    processGroup ? endRemainingGroup(child.pid, signal, deadline) : Promise.resolve();

  if (hasExited(child)) return endGroup();
  if (typeof child.pid !== 'number') {
    throw new Error('killProcessTree was called with a child that never spawned: it has no pid.');
  }

  if (options.preKill) {
    try {
      await options.preKill();
    } catch {
      // allow-fallback: preKill is a best-effort graceful step (e.g. IPC cancel); escalation still runs
    }
    if (hasExited(child)) {
      deadline = Date.now() + graceMs;
      return endGroup();
    }
    deadline = Date.now() + graceMs;
  }

  const descendants: number[] = [];
  const force = (): void => void descendants.push(...forceKill(child, processGroup));

  await new Promise<void>((resolve) => {
    let graceTimer: ReturnType<typeof setTimeout> | undefined;

    const onExit = (): void => {
      if (graceTimer) clearTimeout(graceTimer);
      resolve();
    };
    child.once('exit', onExit);

    // Guard against a race where the child exited between hasExited() and listener attach.
    if (hasExited(child)) {
      child.removeListener('exit', onExit);
      resolve();
      return;
    }

    // Windows has no graceful signal: `child.kill` is a forced termination of the direct child only.
    // A shell that ends there leaves its descendants running with its stdout and stderr open, so the
    // caller never sees `close`. The whole tree therefore ends in the first step.
    if (isWindows) force();
    else signalChild(child, signal, processGroup);

    graceTimer = setTimeout(() => {
      if (!hasExited(child)) force();
    }, graceMs);
    // Do not keep the event loop alive solely for the grace timer.
    graceTimer.unref?.();
  });
  await waitUntil(() => !descendants.some(processExists), SETTLE_MS);
  await endGroup();
}
