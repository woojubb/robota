/**
 * `/rename`, from the command to the screen: the session executes the rename host-side, with no
 * handler of the terminal involved, and the screen shows the session's own name, whether the session
 * had one before or not.
 *
 * Runs the REAL App and TuiInteractionChannel over a real InteractiveSession (scripted provider), with
 * a command module mirroring the real `/rename` contract (returns the `session-rename` host action on
 * the split contract).
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import App from '../App.js';
import { TuiInteractionChannel } from '../TuiInteractionChannel.js';
import { settle } from './helpers/ink-input.js';
import { renderApp } from './helpers/render-app.js';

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
  };
}

/** The name wherever a frame shows it: on the prompt line, then in the status bar. */
function shownNames(frame: string): string[] {
  const places = [/─ "(.+)" ─/u, /Idle {2}\| {2}(.+?) {2}\| {3}Effort/u];
  return places.flatMap((place) => place.exec(frame)?.[1] ?? []);
}

describe('/rename persists host-side and the screen shows the name the session has', () => {
  let cwd: string;
  let channel: TuiInteractionChannel | undefined;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'agent-test-rename-'));
  });

  afterEach(async () => {
    await channel?.stop();
    channel = undefined;
    vi.restoreAllMocks();
    rmSync(cwd, { recursive: true, force: true });
  });

  it.each([
    { which: 'a session that has a name', named: true },
    { which: 'a session without one', named: false },
  ])('for $which', async ({ named }) => {
    const scripted = createScriptedProvider([{ text: 'unused in this test' }]);
    const opened = new TuiInteractionChannel({
      host: testHost,
      cwd,
      provider: scripted.provider,
      model: 'scripted-model',
      ...(named ? { sessionName: 'Before Rename' } : {}),
      commandModules: [renameModule],
    });
    channel = opened;
    // The window title is written past Ink.
    const titles = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const view = await renderApp(
      <App cwd={cwd} createChannel={() => opened} cliAdapter={fakeCliAdapter()} />,
    );
    await settle(() => opened.whenSessionReady());
    expect(shownNames(view.lastFrame())).toEqual(named ? ['Before Rename', 'Before Rename'] : []);

    await settle(() => opened.handleInput('/rename Proof Title'));

    expect(opened.getSession().getName()).toBe('Proof Title');
    expect(shownNames(view.lastFrame())).toEqual(['Proof Title', 'Proof Title']);
    expect(titles.mock.lastCall?.[0]).toBe('\x1b]0;Assistant — Proof Title\x07');
  });
});
