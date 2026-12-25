/**
 * The assertion that a key did nothing holds only if the key arrived, so what `press` promises is
 * pinned here against the installed Ink.
 */
import { Text, useInput } from 'ink';
import React, { useEffect, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { INK_ESCAPE_HOLD_MS, driveClock, mount, passTime, press, settle } from './ink-input.js';

function Probe({ onKey }: { onKey: (name: string) => void }): React.ReactElement {
  useInput((input, key) => onKey(key.escape ? 'esc' : input));
  return <Text>probe</Text>;
}

describe('driving Ink input', () => {
  beforeEach(driveClock);

  it('returns from a lone Esc once Ink delivered it, so the next key is a key of its own', async () => {
    const onKey = vi.fn();
    const { stdin } = await mount(<Probe onKey={onKey} />);

    await press(stdin, '\u001b');
    expect(onKey.mock.calls).toEqual([['esc']]);
    await press(stdin, 'q');
    expect(onKey.mock.calls).toEqual([['esc'], ['q']]);
  });

  it('knows how long Ink holds a lone Esc', async () => {
    const onKey = vi.fn();
    const { stdin } = await mount(<Probe onKey={onKey} />);

    await settle(() => stdin.write('\u001b'));
    await passTime(INK_ESCAPE_HOLD_MS - 1);
    expect(onKey).not.toHaveBeenCalled();
    await passTime(1);
    expect(onKey).toHaveBeenCalledExactlyOnceWith('esc');
  });

  it('returns only when the effects of a render, and the renders they cause, are done', async () => {
    function Chain(): React.ReactElement {
      const [step, setStep] = useState(0);
      useInput(() => setStep(1));
      useEffect(() => {
        if (step > 0 && step < 5) void Promise.resolve().then(() => setStep(step + 1));
      }, [step]);
      return <Text>step {step}</Text>;
    }
    const { stdin, lastFrame } = await mount(<Chain />);

    await press(stdin, 'x');
    expect(lastFrame()).toBe('step 5');
  });
});
