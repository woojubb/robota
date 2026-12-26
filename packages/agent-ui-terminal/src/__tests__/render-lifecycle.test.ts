import { describe, expect, it, vi } from 'vitest';

import { waitForRenderAndStop } from '../render.js';

describe('renderApp lifecycle ownership', () => {
  it('awaits active channel teardown after Ink exits', async () => {
    let release: (() => void) | undefined;
    const end = { outcome: 'left', afterMs: 5000 } as const;
    const stop = vi.fn(() => new Promise<typeof end>((resolve) => (release = () => resolve(end))));
    const onSessionLeft = vi.fn();
    let settled = false;

    const outcome = waitForRenderAndStop(
      async () => {},
      () => ({ stop }),
      onSessionLeft,
    ).then(() => {
      settled = true;
    });
    await Promise.resolve();

    expect(stop).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    release?.();
    await outcome;
    expect(settled).toBe(true);
    expect(onSessionLeft.mock.calls).toEqual([[end]]);
  });

  it('propagates channel teardown failure to the renderApp caller', async () => {
    const stopError = new Error('transport stop failed');

    await expect(
      waitForRenderAndStop(
        async () => {},
        () => ({ stop: vi.fn().mockRejectedValue(stopError) }),
        () => undefined,
      ),
    ).rejects.toBe(stopError);
  });

  it('hands over what became of the session when the render itself failed', async () => {
    const renderError = new Error('render failed');
    const onSessionLeft = vi.fn();

    await expect(
      waitForRenderAndStop(
        () => Promise.reject(renderError),
        () => ({ stop: async () => ({ outcome: 'left', afterMs: 5000 }) }),
        onSessionLeft,
      ),
    ).rejects.toBe(renderError);
    expect(onSessionLeft.mock.calls).toEqual([[{ outcome: 'left', afterMs: 5000 }]]);
  });
});
