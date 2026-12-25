import type { IAIProvider, TUniversalMessage } from '@robota-sdk/agent-core';
import { createRoundtable } from '@robota-sdk/agent-roundtable';
import type { AgentParticipant, RunResult } from '@robota-sdk/agent-roundtable';

function held(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

/**
 * Cancels a run while the host is still handling its first delta, after which the provider sends one
 * more, lets the host's handler finish once the run ended, and reports what nothing handled.
 */
export async function cancelMidDelta(
  conversationId: string,
  participantOver: (provider: IAIProvider) => AgentParticipant,
): Promise<{ result: RunResult; unhandled: unknown[] }> {
  const delivery = held();
  const controller = new AbortController();
  const provider: IAIProvider = {
    name: 'streamer',
    version: 'test',
    async chat(_messages, options): Promise<TUniversalMessage> {
      const emit = (options as { onTextDelta?: (text: string) => void } | undefined)?.onTextDelta;
      const signal = options?.signal;
      const cancelled = new Promise<void>((resolve) =>
        signal?.addEventListener('abort', () => resolve(), { once: true }),
      );
      emit?.('one ');
      if (!signal?.aborted) await cancelled;
      emit?.('two ');
      signal?.throwIfAborted();
      return {
        id: 'r1',
        role: 'assistant',
        content: 'one two',
        state: 'complete',
        timestamp: new Date(),
      };
    },
    async generateResponse() {
      return { content: '' };
    },
    supportsTools: () => false,
    validateConfig: () => true,
  };
  const room = createRoundtable({
    conversationId,
    participants: [participantOver(provider)],
    limits: { maxTurnsPerRun: 1 },
    onEvent: async (event) => {
      if (event.type !== 'delta') return;
      controller.abort(new Error('user pressed stop'));
      await delivery.promise;
    },
  });
  const unhandled: unknown[] = [];
  const onUnhandledRejection = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandledRejection);
  try {
    const result = await room.run({ signal: controller.signal });
    delivery.release();
    // Node reports an unhandled rejection before the next turn of the event loop.
    await new Promise((resolve) => setImmediate(resolve));
    await room.dispose();
    return { result, unhandled };
  } finally {
    process.off('unhandledRejection', onUnhandledRejection);
  }
}
