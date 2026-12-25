/**
 * A model-issued AskUserQuestion renders as the Ink dialog mid-turn and the picked
 * answer returns to the model — end to end against the BUILT CLI binary.
 *
 * Boots with `--session-log` (replay, no model key): the replayed assistant turn calls the
 * AskUserQuestion tool; the real TUI renders the PendingActionPrompt while the turn is
 * executing; pressing Enter picks the highlighted option; the tool result resolves and the replayed
 * follow-up assistant text renders — proving ask → dialog → answer → turn-continue on the real binary.
 */

import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, it } from 'vitest';

import { PROMPT, spawnTui, thenPrompt, writeTuiProviderSettings } from './pty-driver.js';

import type { IPtySession } from './pty-driver.js';

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'ask-user-question.jsonl',
);

describe('AskUserQuestion dialog through the real binary', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-ask-pty-')));
    writeTuiProviderSettings(projectDir); // dummy provider profile; replay answers every call
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    rmSync(projectDir, { recursive: true, force: true });
  });

  it('renders the model question mid-turn, Enter answers it, and the turn continues', async () => {
    session = spawnTui({
      projectDir,
      homeDir: join(projectDir, 'home'),
      // An explicit --name suppresses LLM auto-naming, which would otherwise consume the first
      // replayed response (the tool-call turn) as a title.
      args: ['--session-log', FIXTURE, '--name', 'ask-fixture'],
    });

    await session.waitFor(PROMPT);

    // Trigger the replayed turn: assistant calls AskUserQuestion.
    const asked = await session.submit('go');

    // The dialog renders the model's question with its options while the turn is running.
    await session.waitForSince(asked, /PICK_A_COLOR\W+> Red\W+Blue[\s\S]*Enter Select/);

    // Enter picks the highlighted first option (Red) → the tool result resolves → the replayed
    // follow-up assistant text renders (the turn continued with the user's answer), above the prompt.
    await session.press('\r', thenPrompt(/FINAL_AFTER_ANSWER/));
  });
});
