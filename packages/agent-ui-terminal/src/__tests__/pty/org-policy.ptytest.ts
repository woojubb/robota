/**
 * Real-PTY organization-policy engineering regression scenario.
 *
 * Drives the built Fixture Agent CLI with an isolated HOME. Nothing injects a policy object into the
 * command module: the refusal can only come from the shipped `loadOrgPolicy()` startup path.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PROMPT, spawnTui, thenPrompt } from './pty-driver.js';

import type { IPtySession } from './pty-driver.js';

function writeOrgPolicyFixture(homeDir: string): void {
  const settingsDir = join(homeDir, 'state');
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(
    join(settingsDir, 'settings.json'),
    JSON.stringify({
      currentProvider: 'anthropic',
      providers: {
        anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'pty-dummy-key' },
        openai: { type: 'openai', model: 'gpt-test-model', apiKey: 'pty-dummy-key' },
      },
    }),
    'utf8',
  );
  writeFileSync(
    join(settingsDir, 'org-policy.json'),
    JSON.stringify({ allowedProviders: ['anthropic'], adminContact: 'ops@example.com' }),
    'utf8',
  );
}

describe('organization policy through the built CLI', () => {
  let projectDir: string;
  let homeDir: string;
  let session: IPtySession | undefined;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-pty-org-policy-')));
    homeDir = join(projectDir, 'home');
    writeOrgPolicyFixture(homeDir);
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    rmSync(projectDir, { recursive: true, force: true });
  });

  it('blocks a provider switch forbidden only by the policy loaded from disk', async () => {
    session = spawnTui({ projectDir, homeDir });
    await session.waitFor(PROMPT);

    const since = await session.submit('/provider switch openai');

    await session.waitForSince(
      since,
      thenPrompt(/Provider "openai" is not allowed by your organization policy/),
    );
    expect(session.snapshotSince(since)).toContain('Allowed: anthropic');
  });
});
