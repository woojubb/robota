/**
 * The org policy survives the TUI projection.
 *
 * `toChannelOptions` builds the channel's options field by field. Without `orgPolicy` among them a
 * policy the shell forwards arrives here and is dropped, and `blockedCommands` enforcement is dead
 * in the terminal UI — the most common way to run the CLI — without a word.
 *
 * The type system says so only when the shell writes `orgPolicy,`. A conditional spread such as
 * `...(orgPolicy === null ? {} : { orgPolicy })` BYPASSES TypeScript's excess-property check, so it
 * compiles against an `IRenderOptions` that lacks the field.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadOrgPolicy } from '@robota-sdk/agent-framework/node';
import { describe, expect, it, vi } from 'vitest';

import { toChannelOptions } from '../render.js';
import { TuiInteractionChannel } from '../TuiInteractionChannel.js';
import { buildTuiSessionOptions } from '../tui-session-options.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { IRenderOptions } from '../render.js';

const testHost = createTestFrameworkHost();

const POLICY = { blockedCommands: ['clear'], adminContact: 'ops@x' };

function renderOptions(extra: Partial<IRenderOptions> = {}): IRenderOptions {
  return { host: testHost, cwd: '/work', provider: {} as never, ...extra } as IRenderOptions;
}

describe('the TUI projection carries the org policy', () => {
  it('copies a supplied policy into the channel options', () => {
    const channel = toChannelOptions(renderOptions({ orgPolicy: POLICY as never }));

    expect((channel as { orgPolicy?: unknown }).orgPolicy).toEqual(POLICY);
  });

  it('carries none when none was supplied, so absence stays distinguishable', () => {
    const channel = toChannelOptions(renderOptions());

    expect((channel as { orgPolicy?: unknown }).orgPolicy).toBeUndefined();
  });

  it('preserves the same policy through the channel into the session', () => {
    const channel = toChannelOptions(renderOptions({ orgPolicy: POLICY as never }));

    expect((buildTuiSessionOptions(channel) as { orgPolicy?: unknown }).orgPolicy).toBe(POLICY);
  });

  it('enforces a blocked command from a policy file in a real TUI-owned session', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-test-tui-policy-')));
    mkdirSync(join(home, 'state'));
    writeFileSync(join(home, 'state', 'org-policy.json'), JSON.stringify(POLICY));
    vi.stubEnv('HOME', home);
    let channel: TuiInteractionChannel | undefined;
    try {
      const policy = loadOrgPolicy(join(home, 'state', 'org-policy.json'));
      expect(policy).not.toBeNull();
      channel = new TuiInteractionChannel(
        toChannelOptions(renderOptions({ cwd: home, orgPolicy: policy ?? undefined })),
      );

      const result = await channel.getSession().executeCommand('clear', '');

      expect(result?.success).toBe(false);
      expect(result?.message).toContain('Command /clear is blocked');
      expect(result?.message).toContain('ops@x');
    } finally {
      await channel?.stop();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
