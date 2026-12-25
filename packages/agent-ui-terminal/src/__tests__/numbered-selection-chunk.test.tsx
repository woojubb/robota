import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import MultiSelectList from '../MultiSelectList.js';
import { ScreenReaderProvider } from '../screen-reader-context.js';
import { mount, press } from './helpers/ink-input.js';

const OPTIONS = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
];

describe('numbered selection with chunked input', () => {
  it('acts on the first keystroke of a chunk and leaves the checklist usable', async () => {
    const onConfirm = vi.fn();
    const view = await mount(
      <ScreenReaderProvider enabled>
        <MultiSelectList
          title="Pick"
          options={OPTIONS}
          minSelect={1}
          maxSelect={2}
          onConfirm={onConfirm}
          onCancel={() => undefined}
        />
      </ScreenReaderProvider>,
    );
    expect(view.lastFrame()).toContain('Alpha');
    // Toggle row 1 and commit, delivered as one chunk: the toggle lands, the rest is dropped.
    await press(view.stdin, '1\r\r');
    expect(onConfirm).not.toHaveBeenCalled();
    // A later Enter commits with the toggled row, so the checklist is not stuck.
    await press(view.stdin, '\r');
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(['a']);
  });
});
