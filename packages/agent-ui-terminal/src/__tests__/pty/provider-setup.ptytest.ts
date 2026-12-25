/**
 * Real-PTY provider-setup ask suite.
 *
 * Drives the BUILT CLI binary through `/provider add` so the unified ask seam renders end-to-end on
 * a real terminal: the provider command self-asks (via the injected `askHandler` → `TuiInteractionChannel.askUser`)
 * and the TUI renders the request through `PendingActionPrompt`. Proves the masked secret field hides
 * the typed API key on the real CLI — the User Execution evidence the done-gate requires (no human
 * needed; the PTY drives the binary). Run via `pnpm --filter @robota-sdk/agent-ui-terminal test:pty`
 * against a freshly built CLI.
 */

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ESCAPE,
  PROMPT,
  removeCliFixture,
  spawnTui,
  writeTuiProviderSettings,
} from './pty-driver.js';

import type { IPtySession } from './pty-driver.js';

const SECRET = 'topsecretapikey';

describe('provider setup ask through a real PTY', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-pty-provider-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    await removeCliFixture(projectDir);
  });

  it('/provider add asks the masked API-key field and never echoes the secret', async () => {
    session = spawnTui({ projectDir, homeDir: join(projectDir, 'home') });
    await session.waitFor(PROMPT);

    // The provider command self-asks; the first anthropic setup step is the masked API key.
    const asked = await session.submit('/provider add anthropic');
    await session.waitForSince(asked, /Anthropic API key[\s\S]*Enter Submit · Esc Cancel/);

    // The masked field must render `*`, not the plaintext.
    await session.type(SECRET, '*'.repeat(SECRET.length));
    expect(session.snapshot()).not.toContain(SECRET);

    // Esc cancels the wizard (no settings write / restart effect); the secret stays off-screen.
    await session.press(ESCAPE, /Provider setup cancelled\./);
    expect(session.snapshot()).not.toContain(SECRET);
  });
});
