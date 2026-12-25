/**
 * User Execution Test Scenarios — color/motion degradation and palette-token colors on
 * the BUILT CLI binary in a real PTY (run by `test:pty`; requires `pnpm build:deps` first).
 *
 * Scenario 1 (NO_COLOR legibility): `NO_COLOR=1` through a replayed conversation → the raw pty
 *   transcript contains ZERO SGR color sequences (30-38/40-48/90-97/100-107 params, incl. 38;5 /
 *   48;5 extended forms). Because NO color code may appear at all, this also proves the repeated
 *   waiting-state frames show zero WaveText color churn (motion is static: the
 *   `isInteractiveColorTerminal()` gate creates no interval under NO_COLOR).
 * Scenario 2 (normal-run consistency): color on → the persisted tool summary renders the
 *   `STATUS_SYMBOL.success` glyph in the resolved theme's status color (green, ESC[32m — sourced
 *   from `colors.status` through `statusGlyphColor`), the assistant label renders the accent token
 *   (cyan, ESC[36m), and the markdown diff block carries the theme's diff SGR pairs (38;5;120 on
 *   48;5;22 for added lines under the default `dark` theme).
 *   Reachability note (recorded limit): a permission DENY short-circuits before tool-start, so the
 *   framework emits no tool-summary entry for it — the denied (`yellowBright`) unification is
 *   therefore pinned at component level (`message-list-rendering.test.tsx`), while this scenario
 *   evidences the same glyph→status-colour sourcing end-to-end via the success kind.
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
  writeTuiProviderSettings,
} from './pty-driver.js';
import { stripAnsi } from './spawn-pty.js';
import { DARK_THEME } from '../../theme/built-in-themes.js';
import { background, foreground } from '../../theme/index.js';

import type { IPtySession } from './pty-driver.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const REPLAY_FIXTURE = join(FIXTURES, 'replay-conversation.jsonl');
const COLORS_FIXTURE = join(FIXTURES, 'colors.jsonl');

/** SGR params that set a color (foreground/background, basic/bright/extended). */
const COLOR_PARAM = /^(?:3[0-8]|39|4[0-8]|49|9[0-7]|10[0-7])$/;

/** Every SGR color param present in a raw pty transcript (e.g. ['33', '38;5;210'→'38']). */
function sgrColorParams(raw: string): string[] {
  const params: string[] = [];
  // eslint-disable-next-line no-control-regex -- scanning raw SGR escape bytes by design
  for (const match of raw.matchAll(/\x1b\[([0-9;]*)m/g)) {
    // In an extended sequence (38;5;n / 48;5;n) the payload params are not themselves
    // color-setters, but the leading 38/48 is — flagging it is sufficient and exact.
    for (const param of (match[1] === '' ? '0' : match[1]).split(';')) {
      if (COLOR_PARAM.test(param)) {
        params.push(param);
        break; // one flagged param per sequence is enough evidence
      }
    }
  }
  return params;
}

describe('color/motion through the real binary', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-no-color-pty-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    await removeCliFixture(projectDir);
  });

  it('S1: NO_COLOR=1 → legible output, zero SGR color sequences, no animation', async () => {
    session = spawnTui({
      projectDir,
      homeDir: join(projectDir, 'home'),
      args: ['--session-log', REPLAY_FIXTURE],
      env: { NO_COLOR: '1' },
    });

    await session.waitFor(PROMPT);
    const sent = await session.submit('hello');

    // The replayed turn completes and the output stays legible (content + labels present).
    await session.waitForSince(sent, thenIdle(/You:[\s\S]*REPLAYED_ANSWER_42/));

    // Zero SGR color sequences in the ENTIRE raw transcript — which also proves the
    // waiting-state (WaveText) frames carried zero color churn under NO_COLOR.
    expect(sgrColorParams(session.raw())).toEqual([]);
  });

  it('S2: color on → tool summary uses the themes status color, labels use accent, diff uses the themes pairs', async () => {
    session = spawnTui({
      projectDir,
      homeDir: join(projectDir, 'home'),
      args: ['--session-log', COLORS_FIXTURE],
    });

    await session.waitFor(PROMPT);
    const sent = await session.submit('go');

    // The replayed Shell call needs approval in default permission mode → allow it.
    // Its keys answer once it is armed, which the selection cursor shows.
    await session.waitForSince(sent, /Permission Required[\s\S]*> Allow \[y\]/);

    // The turn continues: the second replayed response carries the markdown diff block, and at turn
    // end the persisted tool summary lands above it under `Tool:` (a running turn says `Tools:`).
    await session.press('y', thenIdle(/Tool:\s+✓ Shell[\s\S]*DIFF_DONE/));

    // Only what was persisted: the running turn drew the same glyph, label and diff before it.
    const raw = session.raw().slice(session.raw().lastIndexOf('Tool:'));

    // Persisted tool summary: SSOT glyph + the theme's status colour (success → green, ESC[32m)
    // rendered by the unified MessageList path (STATUS_SYMBOL + statusGlyphColor).
    // eslint-disable-next-line no-control-regex -- asserting on raw SGR escape bytes by design
    expect(raw).toMatch(/\x1b\[32m[^\x1b]*✓ Shell/);

    // Assistant label renders the accent token (cyan → ESC[36m ... "Robota:").
    // eslint-disable-next-line no-control-regex -- asserting on raw SGR escape bytes by design
    expect(raw).toMatch(/\x1b\[36m(?:\x1b\[[0-9;]*m)*Robota:/);

    // Markdown diff block carries the resolved theme's SGR pair (added line: light green on a dark
    // green background) — the values live in the theme.
    const addedBackground = background(DARK_THEME.markdown.diffAddedBackground)('x').split('x')[0];
    const addedForeground = foreground(DARK_THEME.markdown.diffAdded)('x').split('x')[0];
    expect(raw).toContain(`${addedBackground}${addedForeground}`);
    expect(stripAnsi(raw)).toContain('+ added line');
  });
});
