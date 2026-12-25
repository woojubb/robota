/**
 * What tells a process from a later one with its pid, read from the real machine where the platform
 * can answer. On macOS the real `ps` and `sysctl` answer without the deadline the product puts on
 * them, so what they print is checked and how fast they print it is not.
 */

import { execFileSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import {
  readBootId,
  readDarwinStartTime,
  readPidNamespace,
  readProcessStartTime,
} from './process-identity.js';

const POSIX = process.platform === 'linux' || process.platform === 'darwin';
/** Above the highest pid either kernel hands out, so no process has it. */
const NEVER_A_PID = 2 ** 22 + 1;

const runPs = (pid: number): string =>
  execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
    encoding: 'utf8',
    env: { TZ: 'UTC', LC_ALL: 'C' },
    stdio: 'pipe',
  });
const runSysctl = (): string =>
  execFileSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8' });
const realReaders = { readDarwin: (pid: number) => readDarwinStartTime(pid, runPs) };

describe('readProcessStartTime', () => {
  it.runIf(POSIX)(
    'reads the same start time for a live process every time, and none for a pid no process has',
    () => {
      const first = readProcessStartTime(process.pid, realReaders);

      expect(first).toMatch(/\S/u);
      expect(readProcessStartTime(process.pid, realReaders)).toBe(first);
      expect(readProcessStartTime(NEVER_A_PID, realReaders)).toBeUndefined();
    },
  );

  it('has no start time where ps prints none or fails', () => {
    expect(readDarwinStartTime(123, () => '\n')).toBeUndefined();
    expect(
      readDarwinStartTime(123, () => {
        throw new Error('ps exited with 1');
      }),
    ).toBeUndefined();
  });

  it('asks the macOS reader on macOS, and answers nothing on Windows unless the host supplies a reader', () => {
    const readDarwin = (pid: number): string | undefined =>
      pid === 123 ? 'darwin-birth' : undefined;
    const readWindows = (pid: number): string | undefined => (pid === 123 ? '133000' : undefined);

    expect(readProcessStartTime(123, { platform: 'darwin', readDarwin })).toBe('darwin-birth');
    expect(readProcessStartTime(123, { platform: 'win32' })).toBeUndefined();
    expect(readProcessStartTime(123, { platform: 'win32', readWindows })).toBe('133000');
  });

  it('answers nothing for a pid that is not a positive integer', () => {
    for (const pid of [0, -1, 1.5, Number.NaN]) {
      expect(
        readProcessStartTime(pid, { platform: 'darwin', readDarwin: () => 'x' }),
      ).toBeUndefined();
    }
  });
});

describe('readBootId', () => {
  it.runIf(POSIX)('names the current boot the same way on every read', () => {
    const boot = readBootId(process.platform, runSysctl);

    expect(boot).toMatch(
      /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/u,
    );
    expect(readBootId(process.platform, runSysctl)).toBe(boot);
  });

  it('is unknown where sysctl prints nothing or fails', () => {
    expect(readBootId('darwin', () => '\n')).toBeUndefined();
    expect(
      readBootId('darwin', () => {
        throw new Error('sysctl timed out');
      }),
    ).toBeUndefined();
  });

  it('has no boot identity on a platform that offers none', () => {
    expect(readBootId('win32')).toBeUndefined();
  });
});

describe('readPidNamespace', () => {
  it.runIf(process.platform === 'linux')('names the pid namespace on Linux', () => {
    expect(readPidNamespace()).toMatch(/^pid:\[\d+\]$/u);
  });

  it('has none where the platform has no pid namespaces', () => {
    expect(readPidNamespace('darwin')).toBeUndefined();
    expect(readPidNamespace('win32')).toBeUndefined();
  });
});
