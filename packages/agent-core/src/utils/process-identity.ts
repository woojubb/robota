/**
 * What tells one process from another that later has its pid, for a registry that keeps pids.
 *
 * A pid is recycled, so a record that names only a pid can later describe an unrelated process. The
 * start time tells a recycled pid from its first owner; the boot id says whether the machine has
 * restarted since, after which no process of a record can be alive; and on Linux the pid namespace
 * says which pid table the number belongs to, since two containers on one kernel each have a pid 1.
 *
 * Whether the owner of a name or a folder still runs is not asked here: that is a lock the owner
 * holds (`@robota-sdk/agent-os/node-lock`), which needs no pid.
 *
 * Every reader answers `undefined` rather than guessing when the platform cannot tell: "no answer" is
 * not "not running", and a caller must treat it as unknown.
 *
 * Sources: Linux reads `/proc/<pid>/stat` (start time in clock ticks since boot),
 * `/proc/sys/kernel/random/boot_id` and `/proc/self/ns/pid`. macOS reads `ps -o lstart=` (whole
 * seconds, in UTC with the C locale so every reader formats it alike) and `kern.bootsessionuuid`, and
 * has no pid namespaces. Windows has none of these here: a host that can read a process creation time
 * passes its own reader, and the boot is unknown.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';

import { withChildSession } from './child-session.js';

export interface IReadProcessStartTimeOptions {
  readonly platform?: string;
  /** macOS reader; defaults to {@link readDarwinStartTime}. */
  readonly readDarwin?: (pid: number) => string | undefined;
  /** Windows reader. There is no default: without one, Windows answers `undefined`. */
  readonly readWindows?: (pid: number) => string | undefined;
}

const PROBE_TIMEOUT_MS = 1_000;

/** Read a process's start time from `/proc`, or undefined when the process is gone or unreadable. */
function readProcStartTime(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Field 22 is starttime. The comm field can contain spaces and parentheses, so the split is
    // anchored on the LAST ')' rather than on whitespace — splitting naively mis-indexes every
    // field for a process whose name contains a space.
    const afterComm = stat.slice(stat.lastIndexOf(')') + 2);
    return afterComm.split(' ')[19];
  } catch {
    // allow-fallback: undefined means "could not tell", which callers keep distinct from either verdict.
    return undefined;
  }
}

/** macOS has no `/proc`; `ps` supplies a whole-second birth time. */
export function readDarwinStartTime(
  pid: number,
  runPs: (pid: number) => string = (targetPid) =>
    execFileSync(
      '/bin/ps',
      ['-p', String(targetPid), '-o', 'lstart='],
      withChildSession({
        encoding: 'utf8',
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: 128,
        env: { TZ: 'UTC', LC_ALL: 'C' },
      }),
    ),
): string | undefined {
  try {
    const startTime = runPs(pid).trim();
    return startTime === '' ? undefined : startTime;
  } catch {
    // allow-fallback: `ps` exits non-zero for a pid that is gone; both mean "no start time here".
    return undefined;
  }
}

/** A process's start time in a platform-specific form that is equal for the same process. */
export function readProcessStartTime(
  pid: number,
  options: IReadProcessStartTimeOptions = {},
): string | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  const platform = options.platform ?? process.platform;
  if (platform === 'darwin') return (options.readDarwin ?? readDarwinStartTime)(pid);
  if (platform === 'win32') return options.readWindows?.(pid);
  return readProcStartTime(pid);
}

/**
 * The identity of the machine's current boot, or undefined where the platform offers none. macOS has
 * no `/proc`; `sysctl` supplies it there.
 */
export function readBootId(
  platform: string = process.platform,
  runSysctl: () => string = () =>
    execFileSync(
      '/usr/sbin/sysctl',
      ['-n', 'kern.bootsessionuuid'],
      withChildSession({
        encoding: 'utf8',
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: 128,
        env: { LC_ALL: 'C' },
      }),
    ),
): string | undefined {
  try {
    let bootId = '';
    if (platform === 'linux') bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8');
    if (platform === 'darwin') bootId = runSysctl();
    return bootId.trim() === '' ? undefined : bootId.trim();
  } catch {
    // allow-fallback: an unreadable boot id is an unknown boot, never a guessed one.
    return undefined;
  }
}

/** The Linux pid namespace this process's pids belong to, such as `pid:[4026531836]`. */
export function readPidNamespace(platform: string = process.platform): string | undefined {
  if (platform !== 'linux') return undefined;
  try {
    return readlinkSync('/proc/self/ns/pid');
  } catch {
    // allow-fallback: an unreadable namespace is unknown, which callers treat as "maybe another one".
    return undefined;
  }
}
