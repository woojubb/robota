import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import InputArea from '../InputArea.js';
import { KeybindingsProvider } from '../keybindings/keybindings-context.js';
import { parseKeybindingsDocument } from '../keybindings/keybinding-registry.js';
import { mount, press } from './helpers/ink-input.js';

import type { IKeybindingsSource } from '../keybindings/node-keybindings-source.js';
import type { ITuiCommandQueryPort } from '../tui-app-channel-port.js';

const commandQueryPort: ITuiCommandQueryPort = {
  getCommands: (filter) =>
    [
      { name: 'help', description: 'Show help', source: 'test' },
      { name: 'permissions', description: 'Permissions', source: 'test' },
    ].filter((command) => command.name.startsWith(filter ?? '')),
  getSubcommands: (parent) =>
    parent === 'permissions'
      ? [{ name: 'retry', description: 'Retry a denial', source: 'test' }]
      : [],
};

describe('InputArea editing keys while the slash autocomplete is open', () => {
  it('deletes with backspace', async () => {
    const { stdin, lastFrame } = await mount(
      <InputArea onSubmit={vi.fn()} isDisabled={false} commandQueryPort={commandQueryPort} />,
    );
    await press(stdin, '/per');
    expect(lastFrame()).toContain('permissions');

    await press(stdin, '\x7f');
    expect(lastFrame()).toMatch(/> \/pe$/m);

    await press(stdin, '\x7f\x7f\x7f');
    expect(lastFrame()).toContain('Type a message or /help');
  });

  it('deletes back out of a tab-completed command whose subcommands stay listed', async () => {
    const { stdin, lastFrame } = await mount(
      <InputArea onSubmit={vi.fn()} isDisabled={false} commandQueryPort={commandQueryPort} />,
    );
    await press(stdin, '/per');
    await press(stdin, '\t');
    expect(lastFrame()).toContain('> /permissions');
    expect(lastFrame()).toContain('retry');

    await press(stdin, '\x7f\x7f');
    expect(lastFrame()).toMatch(/> \/permission$/m);
    expect(lastFrame()).not.toContain('retry');
  });

  it('clears the line with ctrl+u', async () => {
    const { stdin, lastFrame } = await mount(
      <InputArea onSubmit={vi.fn()} isDisabled={false} commandQueryPort={commandQueryPort} />,
    );
    await press(stdin, '/he');
    expect(lastFrame()).toContain('help');

    await press(stdin, '\x15');
    expect(lastFrame()).toContain('Type a message or /help');
  });

  it('moves the cursor with the arrow keys so an insertion lands mid-word', async () => {
    const { stdin, lastFrame } = await mount(
      <InputArea onSubmit={vi.fn()} isDisabled={false} commandQueryPort={commandQueryPort} />,
    );
    await press(stdin, '/pe');
    expect(lastFrame()).toContain('permissions');
    await press(stdin, '\x1b[D');
    await press(stdin, 'r');
    expect(lastFrame()).toMatch(/> \/pre$/m);
  });

  it("follows the user's chat-input bindings, not the defaults", async () => {
    const parsed = parseKeybindingsDocument(
      JSON.stringify({ version: 1, bindings: { 'chat-input': { 'delete-line': 'ctrl+k' } } }),
      '/tmp/keybindings.json',
    );
    if (!parsed.ok) throw new Error(parsed.diagnostic.message);
    const source: IKeybindingsSource = {
      filePath: '/tmp/keybindings.json',
      start: async () => undefined,
      isStarted: () => true,
      ensureFile: async () => '/tmp/keybindings.json',
      getSnapshot: () => parsed.snapshot,
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    const { stdin, lastFrame } = await mount(
      <KeybindingsProvider source={source}>
        <InputArea onSubmit={vi.fn()} isDisabled={false} commandQueryPort={commandQueryPort} />
      </KeybindingsProvider>,
    );
    await press(stdin, '/he');
    expect(lastFrame()).toContain('help');

    await press(stdin, '\x15'); // ctrl+u is no longer bound
    expect(lastFrame()).toMatch(/> \/he$/m);

    await press(stdin, '\x0b'); // ctrl+k
    expect(lastFrame()).toContain('Type a message or /help');
  });
});
