/**
 * Themes, user theme files and plugin theme files, through the BUILT binary in
 * a real PTY (run by `test:pty`; requires `pnpm build:deps` first).
 *
 * What only this level can show: that the theme a user chooses reaches the terminal's actual bytes
 * without a restart, that a theme FILE they wrote is discovered from their home directory and a
 * plugin's from its own, and that a file the run refused is visible to them — at startup and in the
 * picker — rather than silently missing from the list.
 *
 * The transcript is Ink `<Static>` and is not repainted, so a theme change moves the LIVE region;
 * assertions take an offset mark first and read only what arrived after it.
 */
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  completeFrames,
  ESCAPE,
  PROMPT,
  removeCliFixture,
  spawnTui,
  thenIdle,
  writeTuiProviderSettings,
} from './pty-driver.js';
import { stripAnsi } from './spawn-pty.js';

import type { IPtySession } from './pty-driver.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const THEME_FIXTURE = join(FIXTURES, 'themes.jsonl');

const DOWN = '\x1b[B';
const ACCENT = '#56b4e9';
/**
 * {@link ACCENT} as the CLI encodes it for this terminal. `xterm-256color` without `COLORTERM` has 256
 * colours, and the nearest one is 117; a Windows console takes every colour as it is.
 */
const ACCENT_SGR = process.platform === 'win32' ? '38;2;86;180;233' : '38;5;117';

/** More than the single reset a plain frame carries. */
const MINIMUM_SGR_VARIETY = 1;

/** Every SGR sequence in a slice of the raw transcript, as a set — the frame's colour vocabulary. */
function sgrVocabulary(raw: string): Set<string> {
  const found = new Set<string>();
  // eslint-disable-next-line no-control-regex -- scanning raw SGR escape bytes by design
  for (const match of raw.matchAll(/\x1b\[([0-9;]*)m/g)) found.add(match[1] ?? '');
  return found;
}

/** The raw bytes of the committed line that holds the snippet: it is drawn last, after any streaming. */
function snippetLine(raw: string): string {
  const lines = raw.split(/\r?\n/u);
  return lines.findLast((line) => line.includes('answer') && line.includes('42')) ?? '';
}

/** Send a key; returns the raw bytes of the first whole frame that shows `drawn`, with its colours. */
async function frameAfter(session: IPtySession, key: string, drawn: RegExp): Promise<string> {
  const mark = session.raw().length;
  const frame = (): string | undefined =>
    completeFrames(session.raw().slice(mark)).find((candidate) => drawn.test(stripAnsi(candidate)));
  session.write(key);
  await session.waitUntil(`a frame with ${String(drawn)}`, () => frame() !== undefined);
  return frame() ?? '';
}

function seedThemeFiles(homeDir: string): void {
  const themes = join(homeDir, 'state', 'themes');
  mkdirSync(themes, { recursive: true });
  writeFileSync(
    join(themes, 'mine.json'),
    JSON.stringify({
      name: 'Mine',
      base: 'dark',
      // Tokens the IDLE frame actually paints with. Overriding `text.accent` alone proves nothing
      // here: the accent labels live in the transcript, which is `<Static>` and is never repainted,
      // so a run with nothing submitted would show the same bytes either way.
      overrides: {
        colors: {
          text: { accent: ACCENT, muted: ACCENT },
          border: { focused: ACCENT, muted: ACCENT },
          status: { idle: ACCENT },
        },
      },
    }),
  );
  writeFileSync(
    join(themes, 'broken.json'),
    JSON.stringify({ overrides: { colors: { text: { accent: 'not-a-colour' } } } }),
  );

  const pluginVersionDir = join(
    homeDir,
    'state',
    'plugins',
    'cache',
    'fixtures',
    'theme-fixture',
    '1.0.0',
  );
  mkdirSync(join(pluginVersionDir, '.claude-plugin'), { recursive: true });
  writeFileSync(
    join(pluginVersionDir, '.claude-plugin', 'plugin.json'),
    JSON.stringify({
      name: 'theme-fixture',
      version: '1.0.0',
      description: 'a themes-only fixture plugin',
      features: {},
    }),
  );
  mkdirSync(join(pluginVersionDir, 'themes'), { recursive: true });
  writeFileSync(
    join(pluginVersionDir, 'themes', 'plugged.json'),
    JSON.stringify({ name: 'Plugged', base: 'light' }),
  );
}

describe('themes through the real binary', () => {
  let projectDir: string;
  let homeDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-themes-pty-')));
    writeTuiProviderSettings(projectDir);
    homeDir = join(projectDir, 'home');
    seedThemeFiles(homeDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    await removeCliFixture(projectDir);
  });

  it('S1: lists user and plugin themes, refuses a broken file out loud, and switches without a restart', async () => {
    session = spawnTui({
      projectDir,
      homeDir,
      args: ['--session-log', THEME_FIXTURE],
      env: { FORCE_COLOR: '3' },
    });

    // The refused file says so ONCE, at startup, with the path that refused it.
    await session.waitFor(/Skipped theme "broken\.json": \$\.overrides\.colors\.text\.accent/);
    await session.waitFor(PROMPT);

    // `/theme list` sees the built-ins AND both files, each with where it came from.
    const listMark = await session.submit('/theme list');
    await session.waitForSince(listMark, thenIdle(/Available themes:/));
    const listed = session.snapshotSince(listMark);
    expect(listed).toContain('dark — Dark');
    expect(listed).toContain('custom:mine — Mine (dark, user)');
    expect(listed).toContain('custom:theme-fixture:plugged — Plugged (light, plugin)');

    // Applying the user's own theme puts ITS accent colour on the wire, with no restart.
    const applyMark = await session.submit('/theme custom:mine');
    // A RAW mark of its own: the submit's mark indexes the ANSI-STRIPPED transcript, so slicing
    // `raw()` with it lands at an unrelated byte.
    const applyRawMark = session.raw().length;
    await session.waitForSince(applyMark, /Applied: theme Mine/);
    await session.waitUntil('the accent colour of the applied theme', () =>
      session!.raw().slice(applyRawMark).includes(ACCENT_SGR),
    );
  });

  it('S2: the picker previews on move, restores on escape, and shows the refused file as a row', async () => {
    session = spawnTui({
      projectDir,
      homeDir,
      args: ['--session-log', THEME_FIXTURE],
      env: { FORCE_COLOR: '3' },
    });
    await session.waitFor(PROMPT);

    const openRawMark = session.raw().length;
    const openMark = await session.submit('/theme');
    // The refused file is a row that carries its reason — the startup line has long since scrolled.
    await session.waitForSince(openMark, /Theme[\s\S]*Skipped "broken\.json"[\s\S]*Esc Cancel/);

    // Moving the highlight repaints the live region in the previewed theme: new SGR appears that
    // the frame did not carry before the move.
    const before = sgrVocabulary(session.raw().slice(openRawMark));
    const moved = await frameAfter(session, DOWN, /> Light — light, built-in/);
    const after = sgrVocabulary(moved);

    // Escape leaves the persisted theme in place. Not only "nothing was applied": the colours the
    // PREVIEW introduced are gone from the frame, which is what "restores" has to mean when the
    // preview was visible rather than merely recorded.
    const previewed = [...after].filter((sequence) => !before.has(sequence));
    expect(previewed.length).toBeGreaterThan(0);
    const escapeMark = session.outputOffset();
    const restored = sgrVocabulary(await frameAfter(session, ESCAPE, PROMPT));
    // The symmetric guard: a post-escape frame carrying no SGR at all would satisfy the filter
    // below without measuring anything, which is the fail-toward-green shape.
    expect(restored.size).toBeGreaterThan(0);
    expect(previewed.filter((sequence) => restored.has(sequence))).toEqual([]);
    // Commands run in order, so an applied theme would have been reported before this answer.
    const listMark = await session.submit('/theme list');
    await session.waitForSince(listMark, thenIdle(/Available themes:/));
    expect(session.snapshotSince(escapeMark)).not.toContain('Applied: theme');
  });

  it('S3: syntax highlighting is switched off for later renders and the scrollback keeps its own', async () => {
    session = spawnTui({
      projectDir,
      homeDir,
      args: ['--session-log', THEME_FIXTURE],
      env: { FORCE_COLOR: '3' },
    });
    await session.waitFor(PROMPT);

    const firstMark = await session.submit('show me a snippet');
    const firstRawMark = session.raw().length;
    await session.waitForSince(firstMark, thenIdle(/SNIPPET_DONE/));
    const highlighted = session.raw().slice(firstRawMark);
    // The TEXT is read from the stripped transcript: a highlighted block carries SGR BETWEEN its
    // tokens, so the source line is not contiguous in the raw bytes — which is the point.
    expect(session.snapshotSince(firstMark)).toContain('const answer = 42;');
    // cli-highlight coloured the keyword: the block carries SGR the plain text would not.
    expect(sgrVocabulary(highlighted).size).toBeGreaterThan(MINIMUM_SGR_VARIETY);

    const offMark = await session.submit('/theme syntax off');
    await session.waitForSince(offMark, thenIdle(/syntax highlighting off/));

    const secondMark = await session.submit('show me a snippet');
    const secondRawMark = session.raw().length;
    await session.waitForSince(secondMark, thenIdle(/SNIPPET_DONE/));

    // The same source, rendered again. Asserting only that the TEXT is there would pass whether
    // or not `/theme syntax off` reached a render site — which is the defect this package has
    // already shipped once — so the assertion is on the line's own SGR: the second render of the
    // same line carries strictly fewer distinct sequences than the highlighted first.
    const plain = session.raw().slice(secondRawMark);
    expect(session.snapshotSince(secondMark)).toContain('const answer = 42;');
    // Both lines must actually be there. Without this the comparison is asymmetric toward green:
    // a missing second line measures zero sequences and every assertion below passes.
    expect(snippetLine(highlighted)).not.toBe('');
    expect(snippetLine(plain)).not.toBe('');
    const highlightedLine = sgrVocabulary(snippetLine(highlighted));
    const plainLine = sgrVocabulary(snippetLine(plain));
    expect(highlightedLine.size).toBeGreaterThan(plainLine.size);
    expect([...highlightedLine].some((sequence) => !plainLine.has(sequence))).toBe(true);
  });

  it('S4: --reduced-motion is reported as pinned for the run, and colour stays on', async () => {
    session = spawnTui({
      projectDir,
      homeDir,
      args: ['--session-log', THEME_FIXTURE, '--reduced-motion'],
      env: { FORCE_COLOR: '3' },
    });
    await session.waitFor(PROMPT);

    const mark = await session.submit('/theme list');
    const rawMark = session.raw().length;
    await session.waitForSince(mark, thenIdle(/Available themes:/));
    const listed = session.snapshotSince(mark);
    // The pin is reported, not silently obeyed.
    // What THIS RUN does, and what is saved — two facts, never one in place of the other. This
    // line once read `reduced motion: off (… pinned by flag)`.
    expect(listed).toContain('reduced motion: on for this run (pinned by flag; saved off)');
    // Colour is untouched by the motion decision.
    expect(sgrVocabulary(session.raw().slice(rawMark)).size).toBeGreaterThan(MINIMUM_SGR_VARIETY);
  });
});
