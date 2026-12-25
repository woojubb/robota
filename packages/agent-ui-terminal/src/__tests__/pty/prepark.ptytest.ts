/** The pre-write park on the built CLI, observed through a real PTY. */

import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FRAME_END,
  FRAME_START,
  PROMPT,
  spawnTui,
  writeTuiProviderSettings,
} from './pty-driver.js';
import { stripAnsi } from './spawn-pty.js';

import type { IPtySession } from './pty-driver.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const REPLAY_FIXTURE = join(FIXTURES, 'replay-conversation.jsonl');

const PARK_MS = 1000;
const ANSWER = 'REPLAYED_ANSWER_42';
// eslint-disable-next-line no-control-regex -- matching the escapes IS the point here
const OSC_133 = /\x1b\]133;[ABCD]\x07/g;

/** The synchronized-output window the answer is in, once it has closed. */
function answerWindow(output: string): string | undefined {
  const answer = output.indexOf(ANSWER);
  if (answer < 0) return undefined;
  const previousClose = output.lastIndexOf(FRAME_END, answer);
  const start = output.indexOf(
    FRAME_START,
    previousClose < 0 ? 0 : previousClose + FRAME_END.length,
  );
  if (start < 0 || start > answer) throw new Error('Answer has no open synchronized-output window');
  const close = output.indexOf(FRAME_END, answer);
  const nested = output.indexOf(FRAME_START, start + FRAME_START.length);
  const inside = output.slice(start + FRAME_START.length, close < 0 ? undefined : close);
  if ((nested >= 0 && (close < 0 || nested < close)) || inside.match(OSC_133) !== null)
    throw new Error('Interleaved synchronized-output windows');
  return close < 0 ? undefined : output.slice(start, close + FRAME_END.length);
}

/** The mount-time prompt-start must precede the answer. */
function expectMarksOrderedWithTheTurn(raw: string): void {
  const promptStart = raw.indexOf('\x1b]133;A\x07');
  expect(promptStart).toBeGreaterThanOrEqual(0);
  expect(promptStart).toBeLessThan(raw.indexOf(ANSWER));
}

function spawnScenario(projectDir: string, preparkMs: number): IPtySession {
  return spawnTui({
    projectDir,
    homeDir: join(projectDir, 'home'),
    args: ['--session-log', REPLAY_FIXTURE, '--screen-reader', '--name', 'prepark-scenario'],
    env: {
      PRODUCT_SCREEN_READER_STARTUP_QUIET_MS: '0',
      PRODUCT_SCREEN_READER_PREPARK_MS: String(preparkMs),
    },
  });
}

describe('the pre-write park through the real binary', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-prepark-pty-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    rmSync(projectDir, { recursive: true, force: true });
  });

  it('the turn commit waits the interval after the echo, its chunks are contiguous, and the marks stay in order', async () => {
    const running = spawnScenario(projectDir, PARK_MS);
    session = running;
    await running.waitFor(PROMPT);

    // The echo is written after this moment and the turn commit an interval after the echo, so the
    // interval bounds the wait from below: a slow machine only adds to it.
    const typedAt = Date.now();
    const submitted = await running.submit('hello');
    await running.waitForSince(submitted, ANSWER.slice(0, 'REPLAYED'.length));
    expect(Date.now() - typedAt).toBeGreaterThanOrEqual(PARK_MS);

    await running.waitUntil(
      'the end of the answer’s synchronized-output window',
      () => answerWindow(running.raw()) !== undefined,
    );
    expect(stripAnsi(answerWindow(running.raw()) ?? '')).toMatch(PROMPT);
    expectMarksOrderedWithTheTurn(running.raw());
  });

  it('with a zero interval a commit is written before what follows it', async () => {
    const running = spawnScenario(projectDir, 0);
    session = running;
    await running.waitFor(PROMPT);

    // A new session name is committed to the status line, and the terminal's title is then written
    // past the park. A commit that is held at all therefore comes behind the title.
    await running.submit('/rename renamed-session');
    const titleAt = (): number => running.raw().indexOf('renamed-session\x07');
    await running.waitUntil('the new title', () => titleAt() >= 0);
    expect(stripAnsi(running.raw().slice(0, titleAt()))).toMatch(/\| {2}renamed-session {2}\|/);
  });

  it('reads a window that is cut short, unopened or interleaved as what it is', () => {
    const incomplete = `${FRAME_START}${ANSWER} Type a message`;
    expect(answerWindow(incomplete)).toBeUndefined();
    expect(answerWindow(`${incomplete}${FRAME_END}`)).toBe(`${incomplete}${FRAME_END}`);
    expect(() => answerWindow(`${ANSWER}${FRAME_END}`)).toThrow('no open');
    for (const interleaved of [
      `${FRAME_START}${incomplete}${FRAME_END}`,
      `${incomplete}${FRAME_START}${FRAME_END}`,
      `${incomplete}\x1b]133;A\x07${FRAME_END}`,
    ]) {
      expect(() => answerWindow(interleaved)).toThrow('Interleaved');
    }
  });
});
