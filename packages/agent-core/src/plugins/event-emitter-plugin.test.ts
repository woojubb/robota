/**
 * EventEmitterPlugin error containment (SPEC § EventEmitterPlugin Error
 * Containment). A throwing handler must never take down the process:
 * catchErrors: true (default) swallows after metrics + structured log; the buffered
 * flush timer and the maxSize-overflow flush must never float a rejecting promise.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EventEmitterPlugin } from './event-emitter-plugin';
import { EVENT_EMITTER_EVENTS } from './event-emitter/types';

const EVENT = EVENT_EMITTER_EVENTS.TOOL_SUCCESS;

describe('EventEmitterPlugin error containment', () => {
  let unhandled: unknown[];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };

  beforeEach(() => {
    unhandled = [];
    process.on('unhandledRejection', onUnhandled);
  });
  afterEach(() => {
    vi.useRealTimers();
    process.removeListener('unhandledRejection', onUnhandled);
  });

  it('catchErrors: true (default) — a throwing handler is swallowed, recorded, and logged', async () => {
    const plugin = new EventEmitterPlugin();
    plugin.on(EVENT, () => {
      throw new Error('handler exploded');
    });

    await expect(plugin.emit(EVENT, {})).resolves.toBeUndefined();
    expect(plugin.getStats().totalErrors).toBe(1);
    await plugin.dispose();
  });

  it('catchErrors: false — the handler error rethrows to the emitter caller', async () => {
    const plugin = new EventEmitterPlugin({ catchErrors: false });
    plugin.on(EVENT, () => {
      throw new Error('handler exploded');
    });

    await expect(plugin.emit(EVENT, {})).rejects.toThrow('handler exploded');
    expect(plugin.getStats().totalErrors).toBe(1);
    await plugin.dispose();
  });

  // With catchErrors: false the flush itself rejects, and only the timer is there to catch it.
  it.each([true, false])(
    'buffered flush timer never floats an unhandled rejection (process survival), catchErrors: %s',
    async (catchErrors) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const plugin = new EventEmitterPlugin({
        catchErrors,
        buffer: { enabled: true, maxSize: 1000, flushInterval: 20 },
      });
      plugin.on(EVENT, () => {
        throw new Error('handler exploded in flush');
      });

      await plugin.emit(EVENT, {});
      await vi.advanceTimersByTimeAsync(19);
      expect(plugin.getStats().totalErrors).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      // Read before dispose(), which flushes what is still buffered.
      expect(plugin.getStats().totalErrors).toBe(1);
      await plugin.dispose();
      // one macrotask so any floating rejection would have surfaced
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(unhandled).toEqual([]);
      expect(plugin.getStats().totalErrors).toBe(1);
    },
  );

  it('maxSize-overflow flush never floats an unhandled rejection', async () => {
    const plugin = new EventEmitterPlugin({
      buffer: { enabled: true, maxSize: 1, flushInterval: 60_000 },
    });
    plugin.on(EVENT, () => {
      throw new Error('handler exploded in overflow flush');
    });

    await plugin.emit(EVENT, {});
    expect(plugin.getStats().totalErrors).toBe(1);
    await plugin.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(unhandled).toEqual([]);
    expect(plugin.getStats().totalErrors).toBe(1);
  });
});

describe('EventEmitterPlugin options', () => {
  it.each([0, -1, 1.5, NaN, Infinity, 2 ** 31])(
    'refuses a buffer.flushInterval of %d by name when it is made',
    (flushInterval) => {
      expect(
        () => new EventEmitterPlugin({ buffer: { enabled: true, maxSize: 1000, flushInterval } }),
      ).toThrow(/: buffer\.flushInterval must be/u);
    },
  );
});

it('preserves zero and false tool results in conversation events', async () => {
  const plugin = new EventEmitterPlugin({ events: [EVENT_EMITTER_EVENTS.CONVERSATION_COMPLETE] });
  const receive = vi.fn();
  plugin.on(EVENT_EMITTER_EVENTS.CONVERSATION_COMPLETE, receive);
  await plugin.afterConversation({}, { toolCalls: [{ result: false }, { result: 0 }] });
  expect(receive).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        toolCalls: [
          expect.objectContaining({ result: 'false' }),
          expect.objectContaining({ result: '0' }),
        ],
      }),
    }),
  );
  await plugin.dispose();
});
