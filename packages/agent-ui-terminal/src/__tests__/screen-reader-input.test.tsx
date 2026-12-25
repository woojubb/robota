/**
 * The input area in screen-reader mode.
 *
 * Two things, and they fail for the same reason. The hand-drawn rules above and below the input are
 * repainted with the line, so a reader hears a wall of dashes on every keystroke; and a word
 * deletion leaves a reader announcing what REMAINS, which is precisely not the information wanted.
 */

import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import InputArea from '../InputArea.js';
import { formatDeletionAnnouncement } from '../input-area-rules.js';
import { ScreenReaderProvider } from '../screen-reader-context.js';
import { mount, press, settle } from './helpers/ink-input.js';

function renderInput(enabled: boolean): ReturnType<typeof mount> {
  return mount(
    <ScreenReaderProvider enabled={enabled}>
      <InputArea onSubmit={vi.fn()} isDisabled={false} />
    </ScreenReaderProvider>,
  );
}

describe('the input area chrome', () => {
  it('renders no rule line and no border in the mode', async () => {
    const { lastFrame, unmount } = await renderInput(true);
    const frame = lastFrame() ?? '';
    unmount();

    expect(frame).not.toContain('─');
    expect(frame).not.toMatch(/[╭╮╰╯│┌┐└┘]/u);
    expect(frame).toContain('Type a message');
  });

  it('still renders the rules when the mode is off', async () => {
    const { lastFrame, unmount } = await renderInput(false);
    const frame = lastFrame() ?? '';
    unmount();

    expect(frame).toContain('─');
  });
});

describe('the deletion announcement', () => {
  it('prints `[deleted: <word>]` exactly once after a word deletion', async () => {
    const { stdin, lastFrame, unmount } = await renderInput(true);

    await settle(() => {
      for (const char of 'hello world') stdin.write(char);
    });
    // Ctrl+W — the word delete.
    await press(stdin, '\x17');

    const frame = lastFrame() ?? '';
    unmount();

    const announcement = formatDeletionAnnouncement('world');
    expect(frame).toContain(announcement);
    expect(frame.split(announcement).length - 1).toBe(1);
  });

  it('announces the whole line for a line deletion', async () => {
    const { stdin, lastFrame, unmount } = await renderInput(true);

    await settle(() => {
      for (const char of 'abc') stdin.write(char);
    });
    // Ctrl+U — the line delete.
    await press(stdin, '\x15');

    const frame = lastFrame() ?? '';
    unmount();

    expect(frame).toContain(formatDeletionAnnouncement('abc'));
  });

  it('announces nothing when the mode is off', async () => {
    const { stdin, lastFrame, unmount } = await renderInput(false);

    await settle(() => {
      for (const char of 'hello world') stdin.write(char);
    });
    await press(stdin, '\x17');

    const frame = lastFrame() ?? '';
    unmount();

    expect(frame).not.toContain('[deleted:');
  });
});
