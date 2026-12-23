/**
 * The macOS start-time reader starts `ps`. In secure mode it runs in its own session; in plain mode
 * it gets exactly the options it always had.
 */

import { execFileSync } from 'node:child_process';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { enableOwnChildSessions } from '../node.js';
import { resetChildSessionsForTesting } from '../testing/index.js';
import { readDarwinStartTime } from './process-identity.js';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFileSync: vi.fn(() => 'answer\n') };
});

afterEach(() => {
  resetChildSessionsForTesting();
  vi.mocked(execFileSync).mockClear();
});

function readStartTime(): Array<[unknown, unknown, Record<string, unknown>]> {
  readDarwinStartTime(4242);
  return vi.mocked(execFileSync).mock.calls as unknown as Array<
    [unknown, unknown, Record<string, unknown>]
  >;
}

describe('the start-time reader', () => {
  it('gives its probe the options it always had in plain mode', () => {
    const calls = readStartTime();

    expect(calls.map(([file, , options]) => [file, options])).toEqual([
      [
        '/bin/ps',
        { encoding: 'utf8', timeout: 1000, maxBuffer: 128, env: { TZ: 'UTC', LC_ALL: 'C' } },
      ],
    ]);
  });

  it.skipIf(process.platform === 'win32')(
    'starts its probe in its own session, its options otherwise unchanged, in secure mode',
    () => {
      enableOwnChildSessions();
      const calls = readStartTime();

      expect(calls).toHaveLength(1);
      for (const [, , options] of calls) {
        expect(options).toMatchObject({ detached: true });
        expect(options).not.toHaveProperty('stdio');
      }
    },
  );
});
