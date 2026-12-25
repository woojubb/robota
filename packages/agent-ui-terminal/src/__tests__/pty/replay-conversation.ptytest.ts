/**
 * Deterministic conversation through the real binary via `--session-log` (replay).
 *
 * Runs in the PTY vitest project against the BUILT CLI. Boots with `--session-log <fixture>` so the
 * ReplayProvider answers from a recorded log (no model key, no network), sends a user message, and
 * asserts the recorded assistant response renders and commits to `<Static>` scrollback while the
 * input stays pinned, end-to-end on the real binary.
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
  'replay-conversation.jsonl',
);

describe('replay conversation through the real binary', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-replay-pty-')));
    writeTuiProviderSettings(projectDir); // dummy provider profile so the CLI boots; key never used
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    rmSync(projectDir, { recursive: true, force: true });
  });

  it('replays a recorded assistant turn — streams, commits to scrollback, input pinned', async () => {
    session = spawnTui({
      projectDir,
      homeDir: join(projectDir, 'home'),
      args: ['--session-log', FIXTURE],
    });

    // Boots with the replay provider (no model key used).
    await session.waitFor(PROMPT);

    // Send a user message → the framework calls the provider → ReplayProvider returns the recorded
    // assistant response.
    const sent = await session.submit('hello');

    // The reply commits to scrollback, and the input prompt re-renders below it (live region). The
    // prompt is on screen before the reply, so wait for one drawn after it once the turn has ended.
    await session.waitForSince(sent, thenPrompt(/REPLAYED_ANSWER_42/));
    await session.waitForSince(sent, /REPLAYED_ANSWER_42[\s\S]*Idle/);
  });
});
