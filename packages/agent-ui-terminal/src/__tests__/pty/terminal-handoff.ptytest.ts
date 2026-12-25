/**
 * Real-binary terminal-handoff evidence.
 *
 * Runs in the dedicated PTY vitest project (vitest.pty.config.ts) against the BUILT CLI binary
 * (`pnpm --filter @robota-sdk/agent-cli build` first). Unlike the source-level fixture E2E
 * (`terminal-handoff-pty-e2e` / `command-handoff-pty-e2e`), this drives the WHOLE user path —
 * real CLI → real command pipeline → real `TerminalHandoffController` injected by `render.tsx` →
 * `/shell` — through a real pseudo-terminal, simulating a user typing. It is automated
 * user-execution-level proof: the child runs on the real terminal during the handoff and the TUI
 * frame restores afterward (machine proxy for "no stale frame / clean resume").
 */

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  PROMPT,
  removeCliFixture,
  spawnTui,
  thenIdle,
  writeTuiProviderSettings,
} from './pty-driver.js';

import type { IPtySession } from './pty-driver.js';

/**
 * The child works the number out, so what it prints is never what was typed. A program rather than
 * `echo`: that is a cmdlet in PowerShell, which looks through every module of the machine for it when it
 * has no cache of them.
 */
const COMMAND = `/shell node -p "'HANDOFF_'+(40+2)"`;
/** The child's own line, then the command's report, which follows the return of the terminal. */
const CHILD_OUTPUT = /HANDOFF_42[\s\S]*Command exited \(code 0\)/;

describe('terminal handoff through the real binary', () => {
  let projectDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-handoff-pty-')));
    writeTuiProviderSettings(projectDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    await removeCliFixture(projectDir);
  });

  it('/shell runs a one-shot command on the real terminal and the TUI restores', async () => {
    session = spawnTui({ projectDir, homeDir: join(projectDir, 'home') });

    // Boot.
    await session.waitFor(PROMPT);

    // Run a one-shot shell command. A user-typed command is not permission-gated (that gate is for
    // model/agent-invoked actions), so it runs directly through the handoff.
    const ran = await session.submit(COMMAND);

    // The child's output appears on the real (inherited) terminal during the handoff, and then the
    // TUI reclaims the screen: the prompt frame redraws (clean resume, no hang).
    await session.waitForSince(ran, thenIdle(CHILD_OUTPUT));
  });

  it('committed history (Static) is not re-printed after a /shell handoff', async () => {
    session = spawnTui({ projectDir, homeDir: join(projectDir, 'home') });

    await session.waitFor(PROMPT);

    // The startup banner is committed to the terminal scrollback via a single Ink <Static>.
    // Count its version line; if the handoff resume re-emitted committed history, it would re-print.
    const versionRe = /v\d+\.\d+\.\d+/g;
    const beforeCount = (session.snapshot().match(versionRe) ?? []).length;
    expect(beforeCount).toBeGreaterThanOrEqual(1);

    const ran = await session.submit(COMMAND);
    await session.waitForSince(ran, thenIdle(CHILD_OUTPUT));

    // The app keeps <Static> mounted at a stable tree position across suspend/resume, so the
    // committed banner is NOT re-printed on return.
    const afterCount = (session.snapshot().match(versionRe) ?? []).length;
    expect(afterCount).toBe(beforeCount);
  });
});
