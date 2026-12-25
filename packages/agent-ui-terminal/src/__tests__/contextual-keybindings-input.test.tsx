import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createLoopCommandEntry,
  createRemoteControlCommandEntry,
} from '@robota-sdk/agent-product/command';
import { IME_SUBMIT_DEFER_MS } from '../flows/defer-submit.js';
import InputArea from '../InputArea.js';
import { KeybindingsProvider } from '../keybindings/keybindings-context.js';
import { parseKeybindingsDocument } from '../keybindings/keybinding-registry.js';
import { driveClock, mount, passTime, press } from './helpers/ink-input.js';

import type { IInputAreaHistorySearch } from '../hooks/useInputAreaHistorySearch.js';
import type { IKeybindingsSource } from '../keybindings/node-keybindings-source.js';
import type { ITuiCommandQueryPort } from '../tui-app-channel-port.js';

function source(
  bindings: Record<string, Record<string, string>> = {
    'chat-input': { submit: 'ctrl+j' },
    'autocomplete-menu': { accept: 'ctrl+j' },
  },
): IKeybindingsSource {
  const parsed = parseKeybindingsDocument(
    JSON.stringify({ version: 1, bindings }),
    '/tmp/keybindings.json',
  );
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  return {
    filePath: '/tmp/keybindings.json',
    start: async () => undefined,
    isStarted: () => true,
    ensureFile: async () => '/tmp/keybindings.json',
    getSnapshot: () => parsed.snapshot,
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

describe('InputArea contextual keybindings', () => {
  beforeEach(driveClock);

  it('uses the same chord for autocomplete accept and then chat submit without double execution', async () => {
    const onSubmit = vi.fn();
    const commandQueryPort: ITuiCommandQueryPort = {
      getCommands: () => [{ name: 'help', description: 'Show help', source: 'test' }],
      getSubcommands: () => [],
    };
    const { stdin, lastFrame } = await mount(
      <KeybindingsProvider source={source()}>
        <InputArea onSubmit={onSubmit} isDisabled={false} commandQueryPort={commandQueryPort} />
      </KeybindingsProvider>,
    );
    await press(stdin, '/he');
    expect(lastFrame()).toContain('/help');
    expect(lastFrame()).toContain('Ctrl+J Submit');

    await press(stdin, '\r\n');
    await passTime(IME_SUBMIT_DEFER_MS);
    expect(onSubmit).not.toHaveBeenCalled();

    await press(stdin, '\r\n');
    await passTime(IME_SUBMIT_DEFER_MS);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('/help');
  });

  it.each([
    { name: 'remote-control', firstAction: 'status', entry: createRemoteControlCommandEntry() },
    { name: 'loop', firstAction: 'list', entry: createLoopCommandEntry() },
  ])(
    'resets the selection when autocomplete changes from another parent to /$name',
    async ({ name, firstAction, entry }) => {
      const onSubmit = vi.fn();
      const otherChildren = ['first', 'second', 'third'].map((child) => ({
        name: child,
        description: child,
        source: 'test',
        execute: async () => {},
      }));
      const commandQueryPort: ITuiCommandQueryPort = {
        getCommands: () => [],
        getSubcommands: (parent) =>
          parent === 'other' ? otherChildren : parent === name ? (entry.subcommands ?? []) : [],
      };
      const { stdin, lastFrame } = await mount(
        <KeybindingsProvider source={source()}>
          <InputArea
            initialValue="/other "
            onSubmit={onSubmit}
            isDisabled={false}
            commandQueryPort={commandQueryPort}
          />
        </KeybindingsProvider>,
      );

      await press(stdin, '\x1b[B\x1b[B'); // select index 2 under /other
      expect(lastFrame()).toContain('> third');
      await press(stdin, '\x1b'); // dismiss so the text editor owns the next key
      await press(stdin, '\x15'); // Ctrl+U clears the current line
      await press(stdin, `/${name} `);
      expect(lastFrame()).toContain(`> ${firstAction}`);

      await press(stdin, '\r\n');
      await passTime(IME_SUBMIT_DEFER_MS);
      expect(onSubmit).not.toHaveBeenCalled();
      await press(stdin, '\r\n');
      await passTime(IME_SUBMIT_DEFER_MS);
      expect(onSubmit).toHaveBeenCalledWith(`/${name} ${firstAction}`);
    },
  );

  // The open key and every overlay action are rebindable through the document,
  // and the footer lists the live keys rather than the defaults.
  it('rebinds the history-search open key and its actions through the document', async () => {
    const onSubmit = vi.fn();
    const historySearch: IInputAreaHistorySearch = {
      source: {
        async *read() {
          yield {
            entries: [
              { at: '', sessionId: 'x', project: '/x', text: 'rotate the staging secrets' },
            ],
            skippedLines: 0,
          };
        },
      },
      sessionId: 's1',
      project: '/p',
    };
    const { stdin, lastFrame } = await mount(
      <KeybindingsProvider
        source={source({
          'chat-input': { 'history-search': 'ctrl+o' },
          'history-search': { execute: 'ctrl+x', cancel: 'ctrl+g' },
        })}
      >
        <InputArea onSubmit={onSubmit} isDisabled={false} historySearch={historySearch} />
      </KeybindingsProvider>,
    );
    await press(stdin, '\x12'); // the default ctrl+r no longer opens it
    expect(lastFrame()).not.toContain('(reverse-i-search)');
    await press(stdin, '\x0f'); // ctrl+o
    expect(lastFrame()).toContain('(reverse-i-search)');
    expect(lastFrame()).toContain('Ctrl+X Run');
    expect(lastFrame()).toContain('Ctrl+G Close');
    await press(stdin, '\x18'); // ctrl+x
    expect(onSubmit).toHaveBeenCalledWith('rotate the staging secrets');
  });
});
