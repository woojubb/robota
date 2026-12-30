import { describe, expect, it, vi } from 'vitest';

import { replayingFirst } from '../replaying-first.js';

function setup() {
  const frames = new Set<(frame: string) => void>();
  const channel = replayingFirst(
    {
      send: (frame) => {
        for (const handler of frames) handler(frame);
      },
      onFrame: (handler) => {
        frames.add(handler);
        return () => frames.delete(handler);
      },
      onClose: () => () => undefined,
      close: () => frames.clear(),
    },
    'opening',
  );
  return channel;
}

describe('a peer channel after the opening frame has been consumed', () => {
  it('replays only to the first subscriber after registration returns', async () => {
    const channel = setup();
    const first = vi.fn();
    const next = vi.fn();
    channel.onFrame(first);
    channel.onFrame(next);
    expect(first).not.toHaveBeenCalled();
    await Promise.resolve();
    channel.send('next');
    expect(first.mock.calls).toEqual([['opening'], ['next']]);
    expect(next.mock.calls).toEqual([['next']]);
  });

  it('does not deliver a deferred opening to a detached subscriber', async () => {
    const channel = setup();
    const handler = vi.fn();
    channel.onFrame(handler)();
    await Promise.resolve();
    channel.send('next');
    expect(handler).not.toHaveBeenCalled();
  });
});
