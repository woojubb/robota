import React, { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import CjkTextInput from '../CjkTextInput.js';
import { IME_SUBMIT_DEFER_MS } from '../flows/defer-submit.js';
import korean from './__fixtures__/korean-text.json';
import { driveClock, mount, passTime, press } from './helpers/ink-input.js';

/**
 * Integration proof that the CjkTextInput defer-submit includes a trailing IME character whose stdin
 * event arrives JUST AFTER Enter. This exercises the real handler + stateRef + defer wiring (not the pure
 * reducer, which by construction only sees the value captured at Enter and would be accidental-green).
 */
function Harness({ onSubmit }: { onSubmit: (value: string) => void }): React.ReactElement {
  const [value, setValue] = useState('');
  return <CjkTextInput value={value} onChange={setValue} onSubmit={onSubmit} focus />;
}

describe('CjkTextInput defer-submit (integration)', () => {
  beforeEach(driveClock);

  it('includes a trailing syllable that arrives after Enter (greeting without its last syllable + Enter + last syllable → full greeting)', async () => {
    const onSubmit = vi.fn();
    const { stdin } = await mount(<Harness onSubmit={onSubmit} />);

    await press(stdin, korean.greetingWithoutLastSyllable); // composed so far
    await press(stdin, '\r'); // Enter — schedules the deferred submit, does NOT submit synchronously
    await passTime(IME_SUBMIT_DEFER_MS - 1);
    expect(onSubmit).not.toHaveBeenCalled(); // deferred, not immediate

    await press(stdin, korean.greetingLastSyllable); // the final syllable's stdin event lands after Enter; the pipeline is still live

    await passTime(1); // the defer window elapses → the deferred submit fires, re-reading the LATEST value
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(korean.greeting);
  }, 10_000);

  it('a second Enter within the window does not double-submit', async () => {
    const onSubmit = vi.fn();
    const { stdin } = await mount(<Harness onSubmit={onSubmit} />);

    await press(stdin, 'hi');
    await press(stdin, '\r');
    await passTime(IME_SUBMIT_DEFER_MS - 1);
    await press(stdin, '\r'); // second Enter within the defer window

    // Long enough for a second submit too, had that Enter scheduled one.
    await passTime(IME_SUBMIT_DEFER_MS * 2);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('hi');
  }, 10_000);
});
