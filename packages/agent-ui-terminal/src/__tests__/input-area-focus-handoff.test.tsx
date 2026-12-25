import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import InputArea from '../InputArea.js';
import { mount, press } from './helpers/ink-input.js';

// ESC [ B — the terminal down-arrow sequence Ink parses into `key.downArrow`.
const DOWN_ARROW = '[B';

describe('InputArea ↓ fall-through into the background list', () => {
  it('requests background-list focus when ↓ is pressed on an empty input', async () => {
    const onRequestFocusBackgroundList = vi.fn();
    const { stdin } = await mount(
      <InputArea
        onSubmit={vi.fn()}
        isDisabled={false}
        onRequestFocusBackgroundList={onRequestFocusBackgroundList}
      />,
    );
    await press(stdin, DOWN_ARROW);
    expect(onRequestFocusBackgroundList).toHaveBeenCalledTimes(1);
  });

  it('does not request focus while the input is disabled', async () => {
    const onRequestFocusBackgroundList = vi.fn();
    const { stdin } = await mount(
      <InputArea
        onSubmit={vi.fn()}
        isDisabled={true}
        onRequestFocusBackgroundList={onRequestFocusBackgroundList}
      />,
    );
    await press(stdin, DOWN_ARROW);
    expect(onRequestFocusBackgroundList).not.toHaveBeenCalled();
  });

  it('does not cancel a queued prompt while recovery disables the input', async () => {
    const onCancelQueue = vi.fn();
    const { stdin } = await mount(
      <InputArea
        onSubmit={vi.fn()}
        isDisabled
        pendingPrompt="queued prompt"
        onCancelQueue={onCancelQueue}
      />,
    );
    await press(stdin, '\x7F');
    expect(onCancelQueue).not.toHaveBeenCalled();
  });

  it('keeps queued-prompt cancellation active during ordinary thinking disablement', async () => {
    const onCancelQueue = vi.fn();
    const { stdin } = await mount(
      <InputArea
        onSubmit={vi.fn()}
        isDisabled
        isQueueCancellationDisabled={false}
        pendingPrompt="queued prompt"
        onCancelQueue={onCancelQueue}
      />,
    );
    await press(stdin, '\x7F');
    expect(onCancelQueue).toHaveBeenCalledTimes(1);
  });
});
