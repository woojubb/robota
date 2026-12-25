/**
 * Real-PTY TUI suites.
 *
 * Runs in the dedicated PTY vitest project (vitest.pty.config.ts) against the
 * BUILT CLI binary — `pnpm --filter @robota-sdk/agent-cli build` first.
 */

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  exitTui,
  PROMPT,
  removeCliFixture,
  spawnTui,
  thenIdle,
  writeTuiProviderSettings,
} from './pty-driver.js';
import { drawnInput } from './spawn-pty.js';

import type { IPtySession } from './pty-driver.js';

describe('TUI through a real PTY', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-pty-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    await removeCliFixture(projectDir);
  });

  it('boots, opens slash autocomplete, and executes /help as a command', async () => {
    session = spawnTui({ projectDir, homeDir: join(projectDir, 'home') });

    // Boot: prompt + status bar render.
    await session.waitFor(PROMPT);
    await session.waitFor(/Idle/);

    // '/' opens the autocomplete dropdown listing commands.
    await session.press('/', /\/help\s+Show available commands/);

    // The rest key by key, each drawn before the next, stays a command and not a paste.
    for (const typed of ['/h', '/he', '/hel', '/help']) {
      await session.type(typed.slice(-1), drawnInput(typed));
    }
    await session.press('\r', thenIdle(/Available commands:/));
    expect(session.snapshot()).not.toContain('[Pasted text');
  });

  it('/exit confirms then reaches process exit', async () => {
    session = spawnTui({ projectDir, homeDir: join(projectDir, 'home') });
    await session.waitFor(PROMPT);

    // /exit asks for confirmation; answer Yes (the default-highlighted option).
    expect(await exitTui(session)).toBe(0);
  });
});
