/**
 * The platform's browser opener hands the link to the browser and may then stay in the foreground
 * (`xdg-open` without a detected desktop environment does). So it is started and let go, in both
 * modes: the call settles once the opener has started, the opener is never ended with this process or
 * by a timeout, and an opener that cannot start rejects.
 */

import { execFileSync } from 'node:child_process';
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

const POSIX = process.platform !== 'win32';
const url = new URL('https://example.test/authorize');
let bin: string;
let originalPath: string | undefined;
let opener: IForegroundOpener | undefined;

interface IForegroundOpener {
  /** The opener runs; it now waits for its release. */
  readonly started: Promise<void>;
  /** Releases the opener and answers, once it has ended, with everything it did. */
  readonly release: () => Promise<string>;
}

beforeEach(() => {
  bin = realpathSync(mkdtempSync(join(tmpdir(), 'opener-stub-')));
  originalPath = process.env.PATH;
});

afterEach(async () => {
  await opener?.release();
  opener = undefined;
  vi.useRealTimers();
  resetChildSessionsForTesting();
  process.env.PATH = originalPath;
  rmSync(bin, { recursive: true, force: true });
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
  let said = '';
  pipe.on('data', (chunk) => {
    said += String(chunk);
  });
  const started = once(pipe, 'data').then(() => undefined);
  // The release end is closed only once the opener has ended, so its line cannot be lost.
  const ended = once(pipe, 'end').then(() => {
    closeSync(releaseFd);
    return said;
  });
  let released = false;
  return {
    started,
    release: () => {
      if (!released) writeSync(releaseFd, '\n');
      released = true;
      return ended;
    },
  };
}

async function openWithForegroundOpener(): Promise<{
  report: () => Promise<string>;
  exitListenersAdded: number;
}> {
  const installed = installForegroundOpener();
  opener = installed;
  // Any clock the call set to end the opener is run out below, before the opener is released.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const exitListeners = process.listenerCount('exit');
  // Settles while the opener is still waiting to be released, or never.
  await openInBrowser(url, { platform: 'linux' });
  const exitListenersAdded = process.listenerCount('exit') - exitListeners;
  await installed.started;
  vi.runAllTimers();
  return { report: installed.release, exitListenersAdded };
}

describe.skipIf(!POSIX)('opening the browser', () => {
  it('resolves as soon as the opener starts in plain mode, while the opener stays in the foreground', async () => {
    const { report } = await openWithForegroundOpener();

    // `released` is written only by an opener that nothing ended before the test released it.
    expect(await report()).toBe('started\nreleased\n');
  }, 20_000);

  it('resolves at once in secure mode too, and the opener is neither tracked nor ended', async () => {
    enableOwnChildSessions();
    const { report, exitListenersAdded } = await openWithForegroundOpener();

    expect(exitListenersAdded).toBe(0);
    expect(await report()).toBe('started\nreleased\n');
  }, 20_000);

  it('rejects when the opener cannot start (guard)', async () => {
    process.env.PATH = join(bin, 'empty');

    await expect(openInBrowser(url, { platform: 'linux' })).rejects.toThrow(
      'The browser could not be opened.',
    );
  });
});
