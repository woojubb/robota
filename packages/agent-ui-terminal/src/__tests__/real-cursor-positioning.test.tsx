/**
 * Real-terminal-cursor positioning through ink's actual interactive render path.
 *
 * Renders CjkTextInput inside a TransportTUI-shaped harness against a fake TTY stdout
 * (`interactive: true`), then interprets the raw ANSI stream with the same VT logic a terminal
 * emulator (and the OS IME) applies. This is the component-level half of the IME cursor contract:
 * the hardware cursor must be
 * shown ON the input row at the composition column, track CJK width growth, disappear when the
 * input is unfocused (I4), propagate `undefined` on unmount (I4), and the production code must
 * write NOTHING to the real process streams (the PoC row-accounting lesson, I3).
 *
 * The host override opts the capability gate in explicitly — the vitest process has no TTY,
 * so the default gate would (correctly) refuse.
 */

import chalk from 'chalk';
import { Box, Text, render } from 'ink';
import React, { useState } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { FakeTtyStdin, FakeTtyStdout } from './helpers/fake-tty.js';
import { interpretVtStream, type ICursorShowEvent } from './helpers/vt-cursor-interpreter.js';
import CjkTextInput from '../CjkTextInput.js';
import { TerminalCapabilitiesProvider } from '../terminal-capabilities-context.js';
import korean from './__fixtures__/korean-text.json';

const COLS = 60;
const ROWS = 24;
const PROMPT = '> ';

function Harness({
  focus = true,
  bannerLines = 1,
}: {
  focus?: boolean;
  /** Rows rendered above the input — the layout the measured y must follow. */
  bannerLines?: number;
}): React.ReactElement {
  const [value, setValue] = useState('');
  return (
    <Box flexDirection="column">
      {Array.from({ length: bannerLines }, (_, index) => (
        <Text key={index}>banner line {index}</Text>
      ))}
      <Box>
        <Text>{PROMPT}</Text>
        <CjkTextInput value={value} onChange={setValue} availableWidth={COLS - 2} focus={focus} />
      </Box>
      <Text>status line</Text>
    </Box>
  );
}

const tree = (props: React.ComponentProps<typeof Harness>): React.ReactElement => (
  <TerminalCapabilitiesProvider overrides={{ imeCursorPositioning: true }}>
    <Harness {...props} />
  </TerminalCapabilitiesProvider>
);

/** Renders the harness and settles with what the terminal shows and is told to do. */
function renderScenario(props: React.ComponentProps<typeof Harness> = {}) {
  const stdout = new FakeTtyStdout(COLS, ROWS);
  const stdin = new FakeTtyStdin();
  const instance = render(tree(props), {
    stdout: stdout.asInkStdout(),
    stdin: stdin.asInkStdin(),
    interactive: true,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  const terminal = () => interpretVtStream(stdout.stream(), ROWS, COLS);
  return {
    stdout,
    stdin,
    terminal,
    /** The show that puts the cursor in this column, once Ink has written it. */
    shownAt: async (col: number): Promise<ICursorShowEvent> => {
      await stdout.until(() => terminal().showEvents.at(-1)?.col === col);
      return terminal().showEvents.at(-1)!;
    },
    /** Settles once the screen holds this text. */
    screenShows: (text: string) =>
      stdout.until(() => terminal().screen.some((line) => line.includes(text))),
    rerender: (next: React.ComponentProps<typeof Harness>) => instance.rerender(tree(next)),
    exit: async (): Promise<void> => {
      instance.unmount();
      await instance.waitUntilExit();
    },
  };
}

/** The writes a spy saw that move, show or hide the cursor. */
const cursorWrites = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls
    .map(([chunk]) => String(chunk))
    // eslint-disable-next-line no-control-regex -- the escape byte is what is looked for
    .filter((text) => /\u001b\[(?:\?25[hl]|[\d;]*[A-HfJK])/.test(text));

const INPUT_ROW = 1; // banner is row 0, input row is row 1 in the harness frame

describe('real cursor positioning (interactive ink render)', () => {
  const ORIGINAL_CHALK_LEVEL = chalk.level;

  beforeAll(() => {
    chalk.level = 3; // make the drawn inverse cursor observable in bytes, so suppression is provable
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    chalk.level = ORIGINAL_CHALK_LEVEL;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the hardware cursor on the input row at the composition column and tracks CJK growth', async () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write');
    const stderrSpy = vi.spyOn(process.stderr, 'write');

    const { stdout, stdin, terminal, shownAt, exit } = renderScenario();
    await stdin.listening;

    // Composition column: '> ' (2 cols) + two syllables (2 wide chars = 4 cols).
    stdin.send(korean.greetingFirstTwoSyllables);
    expect(await shownAt(6)).toMatchObject({ row: INPUT_ROW });

    stdin.send(korean.greetingThirdSyllable); // one more wide char → +2 columns
    expect(await shownAt(8)).toMatchObject({ row: INPUT_ROW });

    // Every show lands on the input row (never the banner/top region — the crash geometry).
    const { showEvents } = terminal();
    for (const event of showEvents) {
      expect(event.row).toBe(INPUT_ROW);
    }

    // Drawn-cursor suppression: before the first measurement the fallback legitimately draws the
    // inverse block (I1: no guessed rows), but from the first positioned show onward the hardware
    // cursor and the inverse block must never coexist.
    expect(stdout.stream().slice(showEvents[0]!.offset)).not.toContain('\u001b[7m');

    // I3/PoC lesson: the production path never moves the cursor of the real process streams.
    expect(cursorWrites(stdoutSpy)).toEqual([]);
    expect(cursorWrites(stderrSpy)).toEqual([]);

    await exit();
  });

  /**
   * SIGSEGV regression guard, as a test rather than an argument.
   *
   * The Terminal.app Korean-IME crash was root-caused to `setCursorPosition({x, y: 0})` — a
   * CONSTANT row that pointed the hardware cursor at the logo area. The mechanical statement that
   * the bug class is gone is not "the literal is absent from the source" but "the emitted row is a
   * function of the layout": move the input box down and the positioned row must move with it. A
   * hardcoded `y: 0` — or any other constant — cannot satisfy both halves of this test.
   */
  it('SIGSEGV guard: the positioned row FOLLOWS the layout, so a constant y (the y:0 bug) is unrepresentable', async () => {
    const rowsSeen: number[] = [];
    for (const bannerLines of [1, 4]) {
      const { stdin, shownAt, exit } = renderScenario({ bannerLines });
      await stdin.listening;
      stdin.send(korean.greetingFirstTwoSyllables);

      const { row } = await shownAt(6);
      // The input box starts immediately below the banner, so its measured row IS bannerLines.
      expect(row, `banner=${bannerLines}`).toBe(bannerLines);
      // ...and never the top of the frame while any banner occupies it (the crash geometry).
      expect(row, `banner=${bannerLines}`).toBeGreaterThan(0);
      rowsSeen.push(row);
      await exit();
    }
    // Two different layouts must yield two different rows — a constant cannot pass both.
    expect(new Set(rowsSeen).size).toBe(2);
  });

  it('I4: unfocused input never positions the cursor (and keeps the fallback drawn-cursor path off)', async () => {
    const { stdin, terminal, screenShows, rerender, exit } = renderScenario({ focus: false });
    await screenShows('status line');
    stdin.send('x'); // ignored — not focused
    // A frame that comes after the key: a position the key or the mount caused is in it at the latest.
    rerender({ focus: false, bannerLines: 2 });
    await screenShows('banner line 1');

    expect(terminal().showEvents).toEqual([]);
    await exit();
  });

  it('I4: blur withdraws the position (no shows after focus loss) and unmount leaves the cursor visible', async () => {
    const { stdout, stdin, terminal, shownAt, screenShows, rerender, exit } = renderScenario();
    await stdin.listening;
    stdin.send(korean.greetingFirstSyllable);
    await shownAt(4);

    // Blur: the guard fails → setCursorPosition(undefined) → ink hides the hardware cursor and
    // emits NO further positioned shows (the I4 fallback path).
    rerender({ focus: false });
    stdin.send('x'); // ignored — not focused; also must not resurrect the cursor
    const before = stdout.writes.length;
    rerender({ focus: false, bannerLines: 2 });
    await screenShows('banner line 1');
    const frame = stdout.writes.findIndex(
      (text, at) => at >= before && text.includes('banner line 1'),
    );
    const offset = stdout.stream().length - stdout.stream(frame).length;
    expect(terminal().showEvents.filter((event) => event.offset >= offset)).toEqual([]);
    expect(terminal().visible).toBe(false);

    // Unmount: useCursor's cleanup propagates `undefined`; ink's teardown restores a bare,
    // visible cursor (never a freshly positioned one).
    await exit();
    expect(terminal().visible).toBe(true);
  });
});
