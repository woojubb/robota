/**
 * PTY regression for real-terminal-cursor positioning (the OS-IME evidence).
 *
 * Runs the BUILT CLI binary in a real pseudo-terminal and interprets the raw ANSI stream the
 * way a terminal emulator (and the OS IME) does. Two geometries from the implementation contract
 * (the invariants documented on `shouldPositionRealCursor`):
 *
 *  - 24-row pty: while typing CJK, every `ESC[?25h` emitted lands ON the input row at
 *    the composition column — never the top region (the historical hardcoded-y:0 crash geometry).
 *  - 5-row pty: the live frame fills the viewport (ink's fullscreen path, bottom-anchor
 *    off-by-one) — invariant I2 must refuse to position: ZERO cursor-show sequences.
 *
 * Assertions only cover the composition window, from the first frame that draws it: before it the
 * cursor may legitimately show (at the empty prompt), and teardown restores visibility — both are
 * outside the invariant.
 *
 * The second describe block drives four boundary representatives through the real binary. The full
 * terminal/override matrix remains exhaustive in terminal-capabilities.test.ts; process startup is
 * reserved for supported-default, Terminal.app-default-off, force-on, and kill-switch boundaries.
 */

import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import korean from '../__fixtures__/korean-text.json';

import {
  completeFrames,
  FRAME_END,
  PROMPT,
  spawnTui,
  writeTuiProviderSettings,
} from './pty-driver.js';
import { drawnInput, stripAnsi } from './spawn-pty.js';
import {
  REPRESENTATIVE_IME_PTY_CELLS,
  TERMINAL_PROFILES,
  cellLabel,
  expectedImeCursorEnabled,
  profileEnv,
} from '../helpers/terminal-profiles.js';
import { interpretVtStream } from '../helpers/vt-cursor-interpreter.js';

import type { IPtySession } from './pty-driver.js';
import type { ICursorShowEvent } from '../helpers/vt-cursor-interpreter.js';

const COLS = 80;
const COMPOSITION = korean.greetingFirstTwoSyllables;
/** The composition occupies 4 display columns; the prompt adds `> `. */
const COMPOSITION_WIDTH = 4;

interface IProbeResult {
  /** Cursor shows emitted during the composition — what the OS IME would act on. */
  compositionShows: IPlacedCursorShow[];
  /** Column of the `> ` prompt on the input row, or -1 when the composition never rendered. */
  promptCol: number;
}

/** A cursor show, with the row that held the composition at that moment (-1 for none). */
interface IPlacedCursorShow extends ICursorShowEvent {
  inputRow: number;
}

/** The row of an interpreted screen that holds the input `composed`, or -1. */
function rowOf(screen: readonly string[], composed: string): number {
  return screen.findIndex((line) => line.includes(`> ${composed}`));
}

/**
 * Boot the built binary in a pty of the given geometry, type CJK, and report the cursor shows the
 * terminal would have acted on. Shared by the original two cases and by every matrix cell.
 */
async function probe(
  projectDir: string,
  rows: number,
  env: Record<string, string>,
  register: (session: IPtySession) => void,
): Promise<IProbeResult> {
  const session = spawnTui({
    projectDir,
    homeDir: join(projectDir, 'home'),
    cols: COLS,
    rows,
    env,
  });
  register(session);
  await session.waitFor(PROMPT);

  // One syllable at a time: what the first one's commit leads to is written before the second's frame.
  const [first = '', ...rest] = COMPOSITION;
  await session.type(first);
  for (const syllable of rest) await session.type(syllable, drawnInput(COMPOSITION));
  // The cursor is placed at the end of a frame, which the echo in it does not wait for.
  await session.waitUntil('the whole frame that holds the composition', () =>
    completeFrames(session.raw()).some((frame) => stripAnsi(frame).includes(`> ${COMPOSITION}`)),
  );

  const raw = session.raw().slice(0, session.raw().lastIndexOf(FRAME_END));
  const vt = interpretVtStream(raw, rows, COLS);
  const compositionShows = vt.showEvents
    .filter((event) => event.offset > raw.indexOf(first))
    .map((event) => {
      const { screen } = interpretVtStream(raw.slice(0, event.offset), rows, COLS);
      return { ...event, inputRow: rowOf(screen, first) };
    });
  const inputRow = rowOf(vt.screen, COMPOSITION);
  return { compositionShows, promptCol: inputRow < 0 ? -1 : vt.screen[inputRow]!.indexOf('> ') };
}

/** Every show sits on the input row at the composition column (the positive contract). */
function expectPositionedOnInputRow(result: IProbeResult): void {
  expect(result.compositionShows.length).toBeGreaterThan(0);
  expect(result.promptCol).toBeGreaterThanOrEqual(0);
  for (const event of result.compositionShows) {
    // Never the top region (the Terminal.app SIGSEGV geometry), always the input row.
    expect(event.row).toBe(event.inputRow);
  }
  expect(result.compositionShows.at(-1)!.col).toBe(result.promptCol + 2 + COMPOSITION_WIDTH);
}

describe('IME hardware-cursor positioning through a real PTY', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-pty-ime-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    rmSync(projectDir, { recursive: true, force: true });
  });

  it('24-row pty: every cursor show during composition lands on the input row at the composition column', async () => {
    const result = await probe(projectDir, 24, {}, (s) => (session = s));
    expectPositionedOnInputRow(result);
  });

  it('5-row pty (frame ≥ viewport, I2): zero cursor-show sequences during composition', async () => {
    const result = await probe(projectDir, 5, {}, (s) => (session = s));
    expect(result.compositionShows).toEqual([]);
  });
});

/**
 * Representative terminal boundaries, re-runnable through the real binary.
 *
 * PROVES, per cell: the built binary's observable cursor contract under exactly the environment
 * that terminal exports — positioned on the input row when the capability gate says yes, and no
 * cursor shown at all when it says no (Terminal.app's default-off I5 branch, and the
 * `PRODUCT_IME_CURSOR=0` kill switch).
 *
 * DOES NOT PROVE, for a `documented` row: anything about that emulator's own rendering, its
 * pre-edit display, or its OS IME. Terminal.app's historical Korean-IME SIGSEGV in particular is
 * an Apple-side defect that can only be re-checked on macOS; it stays off by default (I5) until
 * someone runs the macOS cells. tmux is additionally driven as a REAL emulator in
 * ime-cursor-tmux.ptytest.ts, where the emulator reports its own cursor position back.
 */
describe('IME cursor terminal matrix — observable cursor contract per terminal', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-pty-ime-matrix-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    rmSync(projectDir, { recursive: true, force: true });
  });

  for (const cell of REPRESENTATIVE_IME_PTY_CELLS) {
    const profile = TERMINAL_PROFILES.find((candidate) => candidate.id === cell.profileId);
    if (!profile) {
      throw new Error(`Unknown representative terminal profile: ${cell.profileId}`);
    }
    const { override } = cell;
    const enabled = expectedImeCursorEnabled(profile, override);
    const verdict = enabled ? 'positions on the input row' : 'never shows the cursor';

    it(`${cellLabel(profile, override)} → ${verdict}`, async () => {
      const env = profileEnv(profile, override);

      const wide = await probe(projectDir, 24, env, (s) => (session = s));
      if (!enabled) {
        expect(wide.compositionShows).toEqual([]);
        return;
      }
      expectPositionedOnInputRow(wide);
      await session?.disposeAsync();
      session = undefined;

      // I2, checked wherever the gate would otherwise allow positioning: a frame that fills the
      // viewport is never positioned into, however capable the terminal is. (For a gated-off
      // cell the 24-row probe above already proves nothing is ever shown.)
      const narrow = await probe(projectDir, 5, env, (s) => (session = s));
      expect(narrow.compositionShows).toEqual([]);
    });
  }
});
