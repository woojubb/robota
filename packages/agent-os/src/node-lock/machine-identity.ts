/**
 * Which machine and which running kernel this is: what a marker's record states, so that whoever
 * finds its lock free later knows whether that says anything here.
 *
 * A lock is known only to the kernel that granted it, and the boot id names that kernel: every
 * container of one kernel reads the same one, and a restart changes it. The host name and the
 * machine id name the machine across restarts. Each reader answers `undefined` rather than guess when
 * the platform cannot tell.
 *
 * Linux reads `/proc/sys/kernel/random/boot_id` and `/etc/machine-id` (or the D-Bus copy). macOS asks
 * the C library for `kern.bootsessionuuid` and the host UUID, so no child process is started. Windows
 * states neither here, and the host name alone names the machine.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';

import { posixLibc } from './posix-libc.js';

export interface IMachineIdentity {
  /** Absent when the host name reads empty. */
  readonly hostname?: string;
  /** The machine identifier as a keyed hash; absent where unreadable or not offered. */
  readonly machineId?: string;
  /** The running kernel's boot; absent where the platform offers none. */
  readonly bootId?: string;
}

const UUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/u;
const DARWIN_UUID_TEXT_BYTES = 37;
const DARWIN_UUID_BYTES = 16;

type TSysctlByName = (
  name: string,
  value: Buffer,
  length: number[],
  newValue: null,
  newLength: number,
) => number;
type TGetHostUuid = (id: Buffer, wait: Buffer) => number;

function readDarwinBootSession(): string | undefined {
  const sysctl = posixLibc().func(
    'int sysctlbyname(const char *name, _Out_ uint8_t *oldp, _Inout_ size_t *oldlenp, void *newp, size_t newlen)',
  ) as TSysctlByName;
  const value = Buffer.alloc(DARWIN_UUID_TEXT_BYTES);
  const length = [value.length];
  if (sysctl('kern.bootsessionuuid', value, length, null, 0) !== 0) return undefined;
  const text = value.subarray(0, Number(length[0])).toString('utf8').replace(/\0+$/u, '');
  return UUID.test(text) ? text : undefined;
}

function readDarwinHostUuid(): string | undefined {
  const getHostUuid = posixLibc().func(
    'int gethostuuid(_Out_ uint8_t *id, const void *wait)',
  ) as TGetHostUuid;
  const id = Buffer.alloc(DARWIN_UUID_BYTES);
  // The wait is a `struct timespec` of zero: answer at once.
  if (getHostUuid(id, Buffer.alloc(16)) !== 0 || id.every((byte) => byte === 0)) return undefined;
  return id.toString('hex');
}

/** The identity of the running kernel's boot, or undefined where the platform offers none. */
export function readBootId(): string | undefined {
  try {
    if (process.platform === 'linux') {
      const id = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      return id === '' ? undefined : id;
    }
    if (process.platform === 'darwin') return readDarwinBootSession();
  } catch {
    // allow-fallback: an unreadable boot id is an unknown boot, never a guessed one.
  }
  return undefined;
}

/** Where Linux keeps the machine id: systemd's file first, then the D-Bus copy older systems have. */
const LINUX_MACHINE_ID_PATHS = ['/etc/machine-id', '/var/lib/dbus/machine-id'] as const;
/** A Linux machine id is 32 lowercase hex digits; anything else ("uninitialized", empty) is none. */
const LINUX_MACHINE_ID = /^[0-9a-f]{32}$/u;

function readRawMachineId(): string | undefined {
  try {
    if (process.platform === 'darwin') return readDarwinHostUuid();
  } catch {
    // allow-fallback: an unreadable host UUID is an unknown machine, never a guessed one.
    return undefined;
  }
  if (process.platform !== 'linux') return undefined;
  for (const path of LINUX_MACHINE_ID_PATHS) {
    try {
      const id = readFileSync(path, 'utf8').trim();
      if (LINUX_MACHINE_ID.test(id)) return id;
    } catch {
      // allow-fallback: a missing or unreadable file only means "try the next source".
    }
  }
  return undefined;
}

/**
 * machine-id(5) asks an application not to use the machine id itself but a hash of it under a fixed
 * value of its own, and the same holds for the host UUID: the raw identifier is never written.
 */
function readMachineId(): string | undefined {
  const raw = readRawMachineId();
  return raw === undefined
    ? undefined
    : createHash('sha256')
        .update(`@robota-sdk/agent-os:machine-id:${raw}`)
        .digest('hex')
        .slice(0, 32);
}

let current: IMachineIdentity | undefined;

/** This machine and its running kernel, read once: none of it changes while the process runs. */
export function readMachineIdentity(): IMachineIdentity {
  if (current !== undefined) return current;
  const host = hostname().trim();
  const machineId = readMachineId();
  const bootId = readBootId();
  current = {
    ...(host === '' ? {} : { hostname: host }),
    ...(machineId === undefined ? {} : { machineId }),
    ...(bootId === undefined ? {} : { bootId }),
  };
  return current;
}
