/**
 * `/settings` still opens the settings screen — now rendered from
 * the requester-routed `ui_intent` session event (the legacy `settings-tui-requested` effect
 * branch is deleted from the TUI). Observed through a real PTY against the BUILT CLI binary
 * (`pnpm --filter @robota-sdk/agent-cli build`).
 */

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, it } from 'vitest';

import {
  ESCAPE,
  PROMPT,
  removeCliFixture,
  spawnTui,
  writeTuiProviderSettings,
} from './pty-driver.js';

import type { IPtySession } from './pty-driver.js';

describe('/settings opens the settings screen via ui_intent', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-settings-pty-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    await removeCliFixture(projectDir);
  });

  it('renders the transports settings screen and Esc returns to the prompt', async () => {
    session = spawnTui({ projectDir, homeDir: join(projectDir, 'home') });
    await session.waitFor(PROMPT);

    // The settings screen opened — from the ui_intent event, not a legacy effect branch.
    const opened = await session.submit('/settings');
    await session.waitForSince(opened, /Settings › Transports/);

    // Esc closes the screen and returns to the idle prompt.
    await session.press(ESCAPE, PROMPT);
  });
});
