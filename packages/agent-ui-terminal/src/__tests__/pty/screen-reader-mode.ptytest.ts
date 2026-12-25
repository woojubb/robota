/**
 * Screen-reader mode on the BUILT CLI binary, in a real PTY.
 *
 * This is the only level at which the claim can be checked. A screen reader has no `aria-live`: the
 * ONLY channel to it is which bytes land in the terminal buffer, so a component test asserting on a
 * frame is asserting on something the reader never sees. Here the transcript is the evidence.
 *
 * The positive is paired with the DEFAULT-OFF proof deliberately: the same fixture, the same
 * binary, one flag apart. Without the negative half, "no box-drawing characters" would also pass if
 * the fixture happened to render none.
 *
 * Runs under `test:pty` against the built CLI (`pnpm build` first).
 */

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  PROMPT,
  removeCliFixture,
  spawnTui,
  thenIdle,
  thenPrompt,
  writeTuiProviderSettings,
} from './pty-driver.js';

import type { IPtySession } from './pty-driver.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const REPLAY_FIXTURE = join(FIXTURES, 'replay-conversation.jsonl');

/** Every box-drawing glyph the TUI draws chrome with, in one class. */
const BOX_DRAWING = /[│─╭╮╰╯┌┐└┘]/u;

/** OSC 133 prompt-start — the mark a terminal turns into jump-to-previous-turn. */
const OSC_133_PROMPT_START = '\x1b]133;A';

describe('screen-reader mode through the real binary', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-screenreader-pty-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    await removeCliFixture(projectDir);
  });

  it('--screen-reader emits no box-drawing chrome, role labels, and OSC 133 marks', async () => {
    session = spawnTui({
      projectDir,
      homeDir: join(projectDir, 'home'),
      args: ['--session-log', REPLAY_FIXTURE, '--screen-reader'],
      // The waits are exercised by their own unit test; a real one here only slows the fixture.
      env: { PRODUCT_SCREEN_READER_STARTUP_QUIET_MS: '0' },
    });

    await session.waitFor(PROMPT);
    const sent = await session.submit('hello');
    // Only the committed answer carries its label; while it streams it is drawn bare.
    await session.waitForSince(sent, thenPrompt(/you:[\s\S]*assistant:[\s\S]*REPLAYED_ANSWER_42/));

    // The transcript is labelled by ROLE, not by vendor: the labels are what was waited for.
    const snapshot = session.snapshot();
    const raw = session.raw();

    // Not one box-drawing character reaches the terminal.
    expect(snapshot).not.toMatch(BOX_DRAWING);

    // The turn boundary is marked for terminals that navigate by it.
    expect(raw).toContain(OSC_133_PROMPT_START);
  });
});

describe('the same fixture with the mode off', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-screenreader-pty-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    await removeCliFixture(projectDir);
  });

  it('the SAME fixture without the flag still renders the bordered UI (default-off)', async () => {
    session = spawnTui({
      projectDir,
      homeDir: join(projectDir, 'home'),
      args: ['--session-log', REPLAY_FIXTURE],
      env: { PRODUCT_TURN_MARKS: '1' },
    });

    await session.waitFor(PROMPT);
    const sent = await session.submit('hello');
    await session.waitForSince(sent, thenIdle(/REPLAYED_ANSWER_42/));

    const snapshot = session.snapshot();

    expect(snapshot).toMatch(BOX_DRAWING);
    expect(snapshot).toContain('You:');
    expect(snapshot).not.toContain('[Screen reader mode:');
    expect(session.raw()).not.toContain(OSC_133_PROMPT_START);
  });
});

describe('configured turn-mark override through the real binary', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-turn-marks-pty-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    await removeCliFixture(projectDir);
  });

  for (const [label, env, expected] of [
    ['WezTerm default', { TERM_PROGRAM: 'WezTerm' }, false],
    ['WezTerm opt-in', { TERM_PROGRAM: 'WezTerm', PRODUCT_TURN_MARKS: '1' }, true],
    ['TTY kill switch', { PRODUCT_TURN_MARKS: '0' }, false],
  ] as const) {
    it(`${label} ${expected ? 'emits' : 'withholds'} OSC 133`, async () => {
      session = spawnTui({
        projectDir,
        homeDir: join(projectDir, 'home'),
        args: ['--screen-reader'],
        env: { ...env, PRODUCT_SCREEN_READER_STARTUP_QUIET_MS: '0' },
      });
      await session.waitFor(PROMPT);
      expect(session.raw().includes(OSC_133_PROMPT_START)).toBe(expected);
    });
  }
});

/**
 * The announcement is the first thing on the terminal. On Windows one notice of the host stands before
 * it: a start says there that sessions of this machine cannot find each other.
 */
function expectAnnouncedFirst(shown: string, announcement: string): void {
  expect(shown).toContain(announcement);
  const before = shown.slice(0, shown.indexOf(announcement)).trim();
  expect(before).toMatch(
    process.platform === 'win32'
      ? /^Local peer discovery is off for this session: [\s\S]*\.$/
      : /^$/,
  );
}

describe('the channel the mode was enabled through', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-screenreader-pty-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    await removeCliFixture(projectDir);
  });

  it('PRODUCT_SCREEN_READER=1 with no flag announces the env channel first', async () => {
    session = spawnTui({
      projectDir,
      homeDir: join(projectDir, 'home'),
      env: { PRODUCT_SCREEN_READER: '1', PRODUCT_SCREEN_READER_STARTUP_QUIET_MS: '0' },
    });

    await session.waitFor(PROMPT);

    expectAnnouncedFirst(session.snapshot(), '[Screen reader mode: on via env]');
  });

  it('--screen-reader beats PRODUCT_SCREEN_READER=0 and says so', async () => {
    session = spawnTui({
      projectDir,
      homeDir: join(projectDir, 'home'),
      args: ['--screen-reader'],
      env: { PRODUCT_SCREEN_READER: '0', PRODUCT_SCREEN_READER_STARTUP_QUIET_MS: '0' },
    });

    await session.waitFor(PROMPT);

    expectAnnouncedFirst(session.snapshot(), '[Screen reader mode: on via flag]');
  });
});
