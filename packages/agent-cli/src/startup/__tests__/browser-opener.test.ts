/**
 * The platform's browser opener hands the link to the browser and may then stay in the foreground
 * (`xdg-open` without a detected desktop environment does). So it is started and let go, in both
 * modes: the call settles once the opener has started, the opener is never ended with this process or
 * by a timeout, and an opener that cannot start rejects.
 */

import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  createReadStream,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

import { enableOwnChildSessions } from '@robota-sdk/agent-core/node';
import { resetChildSessionsForTesting } from '@robota-sdk/agent-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openInBrowser } from '../browser-opener.js';

import type { ChildProcess } from 'node:child_process';

// The real spawn, kept so a test can follow the opener's process and read how it was started.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

const POSIX = process.platform !== 'win32';
const url = new URL('https://example.test/authorize');
let bin: string;
let originalPath: string | undefined;
let opener: IForegroundOpener | undefined;

interface IForegroundOpener {
  /** Follows the started process: once it is gone, nothing waits for it any longer. */
  readonly watch: (child: ChildProcess) => void;
  /** The opener waits for its release, or has ended without getting that far. */
  readonly started: Promise<void>;
  /** Releases the opener and answers, once it has ended, with everything it did. */
  readonly release: () => Promise<string>;
}

beforeEach(() => {
  vi.mocked(spawn).mockClear();
  bin = realpathSync(mkdtempSync(join(tmpdir(), 'opener-stub-')));
  originalPath = process.env.PATH;
});

afterEach(async () => {
  try {
    await opener?.release();
  } finally {
    opener = undefined;
    vi.useRealTimers();
    resetChildSessionsForTesting();
    process.env.PATH = originalPath;
    rmSync(bin, { recursive: true, force: true });
  }
});

/**
 * Puts an opener on PATH that stays in the foreground, as `xdg-open` can, until the test releases it.
 * It writes what it does into a pipe, whose end is the end of the opener.
 */
function installForegroundOpener(): IForegroundOpener {
  const report = join(bin, 'report');
  const release = join(bin, 'release');
  execFileSync('mkfifo', [report, release]);
  writeFileSync(
    join(bin, 'xdg-open'),
    `#!/bin/sh\nexec 3>'${report}'\necho started >&3\nread -r line <'${release}'\necho released >&3\n`,
  );
  chmodSync(join(bin, 'xdg-open'), 0o755);
  process.env.PATH = bin;
  // Open for both directions, so neither this open nor the write waits for the opener to arrive.
  const releaseFd = openSync(release, 'r+');
  // Read from the start, so the opener gets as far as waiting for its release on its own.
  const pipe = createReadStream(report, 'utf8');
  const opened = once(pipe, 'open');
  let said = '';
  pipe.on('data', (chunk) => {
    said += String(chunk);
  });
  let over = false;
  // The release end is closed only once the opener has ended, so its line cannot be lost.
  const ended = once(pipe, 'end').then(() => {
    over = true;
    closeSync(releaseFd);
    return said;
  });
  const started = Promise.race([once(pipe, 'data'), ended]).then(() => undefined);
  // A process that is gone may never have opened the pipe: a writer that comes and goes ends it.
  const endReport = async (): Promise<void> => {
    if (over) return;
    const writer = openSync(report, 'r+');
    await opened;
    closeSync(writer);
  };
  let watched = false;
  let released = false;
  return {
    watch: (child) => {
      watched = true;
      child.once('exit', () => void endReport());
      child.once('error', () => void endReport());
    },
    started,
    release: () => {
      if (!released && !over) writeSync(releaseFd, '\n');
      released = true;
      if (!watched) void endReport();
      return ended;
    },
  };
}

async function openWithForegroundOpener(): Promise<{
  report: () => Promise<string>;
  exitListenersAdded: number;
  spawnOptions: unknown;
}> {
  const installed = installForegroundOpener();
  opener = installed;
  // Any clock the call set to end the opener is run out below, before the opener is released.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const exitListeners = process.listenerCount('exit');
  const opening = openInBrowser(url, { platform: 'linux' });
  const [spawned] = vi.mocked(spawn).mock.results;
  if (spawned?.type === 'return') installed.watch(spawned.value);
  // Settles while the opener is still waiting to be released, or never.
  await opening;
  const exitListenersAdded = process.listenerCount('exit') - exitListeners;
  await installed.started;
  vi.runAllTimers();
  // Node's own `timeout` and `signal` end a child on a clock no fake reaches.
  const spawnOptions = vi.mocked(spawn).mock.calls[0]?.[2];
  return { report: installed.release, exitListenersAdded, spawnOptions };
}

function expectNothingToEndIt(spawnOptions: unknown): void {
  expect(spawnOptions).not.toHaveProperty('timeout');
  expect(spawnOptions).not.toHaveProperty('signal');
}

describe.skipIf(!POSIX)('opening the browser', () => {
  it('resolves as soon as the opener starts in plain mode, while the opener stays in the foreground', async () => {
    const { report, spawnOptions } = await openWithForegroundOpener();

    expectNothingToEndIt(spawnOptions);
    // `released` is written only by an opener still there when the test released it.
    expect(await report()).toBe('started\nreleased\n');
  }, 20_000);

  it('resolves at once in secure mode too, and the opener is neither tracked nor ended', async () => {
    enableOwnChildSessions();
    const { report, exitListenersAdded, spawnOptions } = await openWithForegroundOpener();

    expect(exitListenersAdded).toBe(0);
    expectNothingToEndIt(spawnOptions);
    expect(await report()).toBe('started\nreleased\n');
  }, 20_000);

  it('rejects when the opener cannot start (guard)', async () => {
    process.env.PATH = join(bin, 'empty');

    await expect(openInBrowser(url, { platform: 'linux' })).rejects.toThrow(
      'The browser could not be opened.',
    );
  });
});
