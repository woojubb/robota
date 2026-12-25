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
  REPORTED_ENTER,
  spawnTui,
  writeTuiProviderSettings,
} from './pty-driver.js';
import { drawnInput, stripAnsi } from './spawn-pty.js';

import type { IPtySession } from './pty-driver.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const REPLAY_FIXTURE = join(FIXTURES, 'replay-conversation.jsonl');

/** The longest interval there is, so an echo that the park held would come behind the title. */
const PARK_MS = 5000;
const ANSWER = 'REPLAYED_ANSWER_42';
/** The status line that carries the new session name. */
const RENAMED_STATUS = /\| {2}renamed-session {2}\|/;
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

  it('under the park the chunks of a commit are contiguous, and the marks stay in order', async () => {
    const running = spawnScenario(projectDir, 1000);
    session = running;
    await running.waitFor(PROMPT);

    await running.submit('hello');
    await running.waitUntil(
      'the end of the answer’s synchronized-output window',
      () => answerWindow(running.raw()) !== undefined,
    );
    expect(stripAnsi(answerWindow(running.raw()) ?? '')).toMatch(PROMPT);
    expectMarksOrderedWithTheTurn(running.raw());
  });

  /**
   * Rename the session and return what was on the terminal when its title came. A new name is committed
   * to the status line, and the title is then written straight to the terminal. The park writes a
   * commit only after the run that made it, so behind the title; without the park it is written first.
   * That order says which way a commit went, not for how long the park held it.
   */
  async function shownBeforeTheTitle(running: IPtySession): Promise<string> {
    await running.waitFor(PROMPT);
    // Once this is drawn, nothing that is still held stands in front of what is typed next. The rest
    // goes in one write, so nothing outside the CLI decides when the commit follows the echo.
    await running.type('/rename renamed');
    running.write(`-session${REPORTED_ENTER}`);
    const titleAt = (): number => running.raw().indexOf('renamed-session\x07');
    await running.waitUntil('the new title', () => titleAt() >= 0);
    return stripAnsi(running.raw().slice(0, titleAt()));
  }

  it('a commit goes through the park, and the echo of a key is not held by it', async () => {
    session = spawnScenario(projectDir, PARK_MS);
    const shown = await shownBeforeTheTitle(session);
    expect(shown).toMatch(drawnInput('/rename renamed-session'));
    expect(shown).not.toMatch(RENAMED_STATUS);
  });

  it('with a zero interval a commit does not go through the park', async () => {
    session = spawnScenario(projectDir, 0);
    expect(await shownBeforeTheTitle(session)).toMatch(RENAMED_STATUS);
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
