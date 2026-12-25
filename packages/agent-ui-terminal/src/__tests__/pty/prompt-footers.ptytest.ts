/**
 * User Execution Test Scenarios — prompt footers and key-hint affordance on the BUILT
 * CLI binary in a real PTY (run by `test:pty`; requires `pnpm build:deps` first).
 *
 * Scenario 1: `/` opens the autocomplete → unified footer + `> ` indicator on the selected row.
 * Scenario 2: a replayed model turn drives an ask in each shape (single-select,
 *   multi-select with the dynamic `(min N)` segment, free-text) → all footers share the grammar.
 * Scenario 3: a replayed Shell tool call opens the permission prompt → footer names the real keys
 *   (`←→ Navigate · Enter Confirm`, no Esc); pressing Esc resolves nothing (documented hard-stop).
 */

import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PROMPT, spawnTui, thenPrompt, writeTuiProviderSettings } from './pty-driver.js';
import { formatKeyHints } from '../../key-hint-footer.js';
import { LIST_PICKER_DEFAULT_FOOTER_HINTS } from '../../ListPicker.js';
import { getMultiSelectFooterHints } from '../../MultiSelectList.js';
import { PERMISSION_PROMPT_FOOTER_HINTS } from '../../PermissionPrompt.js';
import { SLASH_AUTOCOMPLETE_FOOTER_HINTS } from '../../SlashAutocomplete.js';
import { TEXT_PROMPT_FOOTER_HINTS } from '../../TextPrompt.js';

import type { IPtySession } from './pty-driver.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const ASK_SHAPES_FIXTURE = join(FIXTURES, 'ask-shapes.jsonl');
const PERMISSION_FIXTURE = join(FIXTURES, 'permission.jsonl');

/** The texts in this order, whatever is drawn between them. A dialog ends with its footer. */
function inOrder(...texts: readonly string[]): RegExp {
  const escaped = texts.map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(escaped.join('[\\s\\S]*'));
}

/**
 * Escape as a terminal that reports keys unambiguously sends it: a key at once. The lone byte becomes
 * a key only once nothing has followed it, so no key could be sent after it in a known order.
 */
const REPORTED_ESCAPE = '\x1b[27u';
const RIGHT = '\x1b[C';
const CTRL_B = '\x02';

describe('prompt footers through the real binary', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-prompt-footers-pty-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    rmSync(projectDir, { recursive: true, force: true });
  });

  it('S1: slash autocomplete shows the unified footer and the > indicator on the selected row', async () => {
    session = spawnTui({ projectDir, homeDir: join(projectDir, 'home') });
    await session.waitFor(PROMPT);

    const opened = await session.press(
      '/',
      inOrder(formatKeyHints(SLASH_AUTOCOMPLETE_FOOTER_HINTS)),
    );

    // The highlighted first row carries the selection indicator in front of the command name.
    expect(session.snapshotSince(opened)).toMatch(/> \/\w+/);
  });

  it('S2: single-select, multi-select (dynamic min segment), and free-text asks share the grammar', async () => {
    session = spawnTui({
      projectDir,
      homeDir: join(projectDir, 'home'),
      args: ['--session-log', ASK_SHAPES_FIXTURE, '--name', 'shapes-fixture'],
    });
    await session.waitFor(PROMPT);

    const asked = await session.submit('go');

    // Shape 1 — single-select (ListPicker default footer), the indicator on the highlighted option.
    await session.waitForSince(
      asked,
      inOrder('PICK_SINGLE', '> Red', formatKeyHints(LIST_PICKER_DEFAULT_FOOTER_HINTS)),
    );

    // Shape 2 — multi-select: min segment shows until satisfiable, then drops.
    const unsatisfied = formatKeyHints(
      getMultiSelectFooterHints({ canConfirm: false, minSelect: 1 }),
    );
    await session.press('\r', inOrder('PICK_MULTI', unsatisfied)); // answer "Red"
    const satisfied = formatKeyHints(getMultiSelectFooterHints({ canConfirm: true, minSelect: 1 }));
    await session.press(' ', inOrder(satisfied)); // toggle Alpha → selection satisfiable

    // Shape 3 — free-text (TextPrompt footer).
    const textFooter = formatKeyHints(TEXT_PROMPT_FOOTER_HINTS);
    await session.press('\r', inOrder('TYPE_TEXT', textFooter)); // confirm

    // The replayed follow-up proves every ask resolved through the shared-grammar prompts.
    const answered = await session.submit('hello');
    await session.waitForSince(answered, thenPrompt(/ALL_SHAPES_DONE/));
  });

  it('S3: permission prompt names the real keys and Esc resolves nothing (explicit hard-stop)', async () => {
    session = spawnTui({
      projectDir,
      homeDir: join(projectDir, 'home'),
      args: ['--session-log', PERMISSION_FIXTURE, '--name', 'perm-fixture'],
    });
    await session.waitFor(PROMPT);

    const asked = await session.submit('go');

    // The replayed Shell call needs approval in default permission mode → prompt renders. Its
    // selection cursor shows once it is armed, which is when its keys answer.
    const footer = formatKeyHints(PERMISSION_PROMPT_FOOTER_HINTS);
    await session.waitForSince(asked, inOrder('Permission Required', '> Allow [y]', footer));

    // Esc is suppressed (a dismissal would be an implicit deny): nothing resolves, so the prompt is
    // still there to take the next key, which moves its cursor off the first option.
    const escaped = session.outputOffset();
    session.write(REPORTED_ESCAPE);
    await session.press(RIGHT, / {2}Allow \[y\]\W+> Allow Shell/);
    expect(session.snapshotSince(escaped)).not.toContain('AFTER_PERMISSION_FLOW');

    // Resolve explicitly (allow) → the tool runs and the turn continues.
    await session.press('y', thenPrompt(/AFTER_PERMISSION_FLOW/));

    // The bytes were an Escape: where one has an effect, they have it.
    await session.press(CTRL_B, /Execution workspace/);
    await session.press(REPORTED_ESCAPE, PROMPT);
  });
});
