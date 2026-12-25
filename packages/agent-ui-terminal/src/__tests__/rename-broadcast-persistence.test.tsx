/**
 * `/rename` persistence proof, TUI half.
 *
 * The spec gates deleting the TUI `renameSession` mutation on a red-first proof that `/rename`
 * (1) persists HOST-side — the session executes the rename, no TUI handler involved — and
 * (2) updates the TUI title via the broadcast `session_renamed` event.
 *
 * Runs the REAL TuiInteractionChannel over a real InteractiveSession (scripted provider) with a
 * command module mirroring the real `/rename` contract (returns the `session-rename` host action
 * on the split contract).
 *
 * Red-first evidence: without the broadcast the TUI has no signal, because the host strips the
 * applied action from the result — so the title would never update.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Text } from 'ink';
import { render } from 'ink-testing-library';
import React, { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { useSideEffects } from '../hooks/useSideEffects.js';
import { TuiCliAdapterProvider } from '../tui-cli-adapter-context.js';
import { TuiInteractionChannel } from '../TuiInteractionChannel.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { IUseSideEffectsOptions } from '../hooks/side-effects-types.js';
import type { ITuiCliAdapter } from '../tui-cli-adapter.js';
import type { ICommandModule } from '@robota-sdk/agent-framework';

const testHost = createTestFrameworkHost();

/** Mirrors the real session-command `/rename` contract: NO mutation in the command, host action only. */
const renameModule: ICommandModule = {
  name: 'rename-proof',
  systemCommands: [
    {
      name: 'rename',
      description: 'Rename the session (test mirror of the real /rename contract)',
      requiresPermission: false,
      execute: (_context, args) => ({
        success: true,
        message: `Session renamed to "${args}".`,
        hostActions: [{ type: 'session-rename', name: args }],
      }),
    },
  ],
};

function fakeCliAdapter(): ITuiCliAdapter {
  return {
    getUserSettingsPath: () => '/tmp/fake-settings.json',
    readSettings: () => ({}),
    reloadPluginCommandSource: vi.fn(),
    applyActiveModelChange: vi.fn().mockReturnValue({ applied: true }),
    getGitBranch: vi.fn().mockReturnValue(undefined),
    getProviderDisplayName: vi.fn((type: string) => type),
  } as unknown as ITuiCliAdapter;
}

describe('/rename persists host-side and the TUI title follows the broadcast', () => {
  let cwd: string;
  let channel: TuiInteractionChannel | undefined;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'agent-test-rename-'));
  });

  afterEach(async () => {
    await channel?.stop();
    channel = undefined;
    rmSync(cwd, { recursive: true, force: true });
  });

  it('host executes the rename; the TUI updates its title from session_renamed only', async () => {
    const scripted = createScriptedProvider([{ text: 'unused in this test' }]);
    channel = new TuiInteractionChannel({
      host: testHost,
      cwd,
      provider: scripted.provider,
      model: 'scripted-model',
      sessionName: 'Before Rename',
      commandModules: [renameModule],
    });
    await channel.start();
    const session = channel.getSession();
    await channel.whenSessionReady();

    const setSessionName = vi.fn();
    const renamed = new Promise<string>((resolve) => setSessionName.mockImplementation(resolve));
    const options = {
      cwd,
      uiEventPort: session,
      commandEffectQueue: {
        enqueueEffects: () => undefined,
        drain: () => undefined,
        clear: () => undefined,
      },
      addEntry: vi.fn(),
      baseHandleSubmit: (input: string) => channel!.handleInput(input),
      setSessionName,
      setStatusLineSettings: vi.fn(),
      refreshStatusLineSettings: vi.fn(),
      refreshAppearanceSettings: vi.fn(),
      showSessionPickerOnStart: false,
    } as unknown as IUseSideEffectsOptions;

    let submit!: (input: string) => Promise<void>;
    let subscribed!: () => void;
    const listening = new Promise<void>((resolve) => (subscribed = resolve));
    function Probe(): React.ReactElement {
      const state = useSideEffects(options);
      submit = state.handleSubmit;
      // Runs after the hook's own effect, which subscribes to the session's events.
      useEffect(() => subscribed(), []);
      return <Text>probe</Text>;
    }
    const instance = render(
      <TuiCliAdapterProvider value={fakeCliAdapter()}>
        <Probe />
      </TuiCliAdapterProvider>,
    );
    await listening;

    await submit('/rename Proof Title');

    // (1) HOST persistence: the session itself performed the rename — no TUI mutation handler.
    expect(session.getName()).toBe('Proof Title');

    // (2) Title update via the broadcast `session_renamed` (the dual-carry legacy effect is
    // stripped by the host applier, so this is the ONLY path that can update the title).
    expect(await renamed).toBe('Proof Title');

    instance.unmount();
  });
});
