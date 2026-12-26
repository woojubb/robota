import { expect, it, vi } from 'vitest';
import { callProviderWithIdleTimeout } from './execution-provider-call.js';
import type { TUniversalMessage } from '../interfaces/messages.js';

it.each(['resolve', 'reject'] as const)(
  'joins opted-in provider cleanup after abort and preserves cancellation on late %s',
  async (outcome) => {
    const controller = new AbortController();
    let release!: () => void;
    const held = new Promise<TUniversalMessage>((resolve, reject) => {
      release = () =>
        outcome === 'reject'
          ? reject(new Error('late provider error'))
          : resolve({
              id: 'late',
              role: 'assistant',
              content: 'late',
              state: 'complete',
              timestamp: new Date(),
            });
    });
    const order: string[] = [];
    const call = (label: string, awaitSettlement: boolean): Promise<unknown> =>
      callProviderWithIdleTimeout(
        async () => held,
        [],
        { signal: controller.signal },
        undefined,
        awaitSettlement,
      )
        .catch((error: unknown) => error)
        .finally(() => order.push(label));
    // The prompt call is cancelled second: a joined call that did not wait would settle before it.
    const joined = call('joined call settled', true);
    const prompt = call('prompt call settled', false);
    controller.abort();
    await prompt;
    order.push('provider released');
    release();
    expect(await joined).toMatchObject({ name: 'AbortError' });
    expect(order).toEqual(['prompt call settled', 'provider released', 'joined call settled']);
  },
);

it('preserves prompt cancellation by default when the provider ignores abort', async () => {
  const controller = new AbortController();
  let release!: () => void;
  const provider = new Promise<TUniversalMessage>((_resolve, reject) => {
    release = () => reject(new Error('late'));
  });
  const work = callProviderWithIdleTimeout(
    async () => provider,
    [],
    { signal: controller.signal },
    undefined,
  );
  controller.abort();
  await expect(work).rejects.toMatchObject({ name: 'AbortError' });
  release();
});

it('does not lose a synchronous provider-triggered cancellation', async () => {
  const controller = new AbortController();
  const chat = vi.fn(async (): Promise<TUniversalMessage> => {
    controller.abort();
    return {
      id: 'late',
      role: 'assistant',
      content: 'late',
      state: 'complete',
      timestamp: new Date(),
    };
  });
  await expect(
    callProviderWithIdleTimeout(chat, [], { signal: controller.signal }, undefined, true),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it('joins provider settlement after an idle timeout without replacing that error', async () => {
  let release!: () => void;
  const held = new Promise<TUniversalMessage>((_resolve, reject) => {
    release = () => reject(new Error('late'));
  });
  const order: string[] = [];
  const call = (label: string, awaitSettlement: boolean): Promise<unknown> =>
    callProviderWithIdleTimeout(async () => held, [], {}, 10, awaitSettlement)
      .catch((error: unknown) => error)
      .finally(() => order.push(label));
  // The prompt call times out second: a joined call that did not wait would settle before it.
  const joined = call('joined call settled', true);
  const prompt = call('prompt call settled', false);
  expect(await prompt).toMatchObject({ message: 'Provider call idle timeout after 10ms' });
  order.push('provider released');
  release();
  expect(await joined).toMatchObject({ message: 'Provider call idle timeout after 10ms' });
  expect(order).toEqual(['prompt call settled', 'provider released', 'joined call settled']);
});

it('treats a streamed reasoning delta as provider activity for the idle timeout', async () => {
  vi.useFakeTimers();
  try {
    const seen: string[] = [];
    const reply: TUniversalMessage = {
      id: 'r',
      role: 'assistant',
      content: 'done',
      state: 'complete',
      timestamp: new Date(),
    };
    const work = callProviderWithIdleTimeout(
      async (_messages, options) => {
        // Six reasoning deltas, each inside the 100ms window, adding up to far more than one window.
        for (let i = 0; i < 6; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 60));
          options.onThinkingDelta?.(`thought ${i}`);
        }
        return reply;
      },
      [],
      { onThinkingDelta: (delta) => seen.push(delta) },
      100,
    );
    await vi.advanceTimersByTimeAsync(400);
    await expect(work).resolves.toBe(reply);
    expect(seen).toHaveLength(6);
  } finally {
    vi.useRealTimers();
  }
});

it.each([true, false])(
  'treats a stream event without text as provider activity, listened to: %s',
  async (listened) => {
    vi.useFakeTimers();
    try {
      const seen: number[] = [];
      const reply: TUniversalMessage = {
        id: 'r',
        role: 'assistant',
        content: 'done',
        state: 'complete',
        timestamp: new Date(),
      };
      const work = callProviderWithIdleTimeout(
        async (_messages, options) => {
          // A hidden thought or a long tool input: events all along, and nothing to show for them.
          for (let sequence = 0; sequence < 6; sequence += 1) {
            await new Promise((resolve) => setTimeout(resolve, 60));
            options.onProviderNativeRawPayload?.({
              provider: 'p',
              payloadKind: 'stream_event',
              sequence,
              payload: {},
            });
          }
          return reply;
        },
        [],
        listened ? { onProviderNativeRawPayload: (event) => seen.push(event.sequence ?? -1) } : {},
        100,
      );
      await vi.advanceTimersByTimeAsync(400);
      await expect(work).resolves.toBe(reply);
      expect(seen).toEqual(listened ? [0, 1, 2, 3, 4, 5] : []);
    } finally {
      vi.useRealTimers();
    }
  },
);

it('keeps a call alive while its connection delivers something, and no longer', async () => {
  vi.useFakeTimers();
  try {
    const work = callProviderWithIdleTimeout(
      async (_messages, options) => {
        for (let i = 0; i < 6; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 60));
          options.onConnectionActivity?.();
        }
        return new Promise<TUniversalMessage>(() => {});
      },
      [],
      {},
      100,
    ).catch((error: unknown) => error);
    let settled = false;
    void work.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(450);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(await work).toMatchObject({ message: 'Provider call idle timeout after 100ms' });
  } finally {
    vi.useRealTimers();
  }
});

it('still times out a provider that goes silent after its last reasoning delta', async () => {
  vi.useFakeTimers();
  try {
    const work = callProviderWithIdleTimeout(
      async (_messages, options) => {
        options.onThinkingDelta?.('one thought');
        return new Promise<TUniversalMessage>(() => {});
      },
      [],
      { onThinkingDelta: () => {} },
      100,
    ).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(150);
    expect(await work).toMatchObject({ message: 'Provider call idle timeout after 100ms' });
  } finally {
    vi.useRealTimers();
  }
});

it('counts reasoning as activity even when the caller does not listen to it', async () => {
  vi.useFakeTimers();
  try {
    const reply: TUniversalMessage = {
      id: 'r',
      role: 'assistant',
      content: 'done',
      state: 'complete',
      timestamp: new Date(),
    };
    const work = callProviderWithIdleTimeout(
      async (_messages, options) => {
        for (let i = 0; i < 6; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 60));
          options.onThinkingDelta?.(`thought ${i}`);
        }
        return reply;
      },
      [],
      {},
      100,
    );
    await vi.advanceTimersByTimeAsync(400);
    await expect(work).resolves.toBe(reply);
  } finally {
    vi.useRealTimers();
  }
});

it('holds an idle bound longer than a timer does for as long as a timer can', async () => {
  vi.useFakeTimers();
  try {
    const longest = 2 ** 31 - 1;
    const work = callProviderWithIdleTimeout(
      async () => new Promise<TUniversalMessage>(() => {}),
      [],
      {},
      longest + 1,
    ).catch((error: unknown) => error);
    let settled = false;
    void work.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(longest - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await work).toMatchObject({ message: `Provider call idle timeout after ${longest}ms` });
  } finally {
    vi.useRealTimers();
  }
});

it('reads a fraction as the next whole millisecond, as the client of the provider is given it', async () => {
  vi.useFakeTimers();
  try {
    const work = callProviderWithIdleTimeout(
      async () => new Promise<TUniversalMessage>(() => {}),
      [],
      {},
      1.5,
    ).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(2);
    expect(await work).toMatchObject({ message: 'Provider call idle timeout after 2ms' });
  } finally {
    vi.useRealTimers();
  }
});
