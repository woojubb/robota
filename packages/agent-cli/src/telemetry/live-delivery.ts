import type { ILivePromptTracePort } from '@robota-sdk/agent-framework';
import type { ILivePromptTraceBatch } from '@robota-sdk/agent-interface/analytics';

export type TLivePromptFailure =
  Parameters<NonNullable<ILivePromptTracePort['onFailure']>>[0] | 'delivery-failed';

type TPromptChannel = 'console' | 'log' | 'metric' | 'trace';

/** A host diagnostic may itself throw or return a rejected promise. */
export function reportLiveFailure(report: () => void): void {
  try {
    void Promise.resolve(report()).catch(() => undefined);
  } catch {
    // The turn and exporter remain independent of the host's diagnostics.
  }
}

/** One active batch per destination. Each content batch can carry a full turn of text. */
export function createLiveDeliveryQueue<T>(
  channel: TPromptChannel | 'content',
  deliver: (batch: T) => Promise<void>,
  onFailure: () => void,
) {
  const capacity = channel === 'content' ? 4 : 8;
  const pending: T[] = [];
  let running = false;
  let closed = false;
  let finish: (() => void) | undefined;
  const drained = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const drain = async (): Promise<void> => {
    // A sink may enqueue or initiate shutdown synchronously during its first write.
    running = true;
    while (pending.length > 0) {
      const batch = pending.shift()!;
      try {
        await deliver(batch);
      } catch {
        // Discard stale work for this destination only. Never retry on shutdown.
        pending.length = 0;
        reportLiveFailure(onFailure);
      }
    }
    running = false;
    if (closed) finish?.();
  };
  return {
    enqueue(batch: T): void {
      if (closed || pending.length >= capacity)
        throw new Error(`Live ${channel} queue unavailable.`);
      pending.push(batch);
      if (!running) void drain();
    },
    shutdown(): Promise<void> {
      closed = true;
      if (!running) finish?.();
      return drained;
    },
  };
}

export function createLivePromptQueue(
  channel: TPromptChannel,
  deliver: (batch: ILivePromptTraceBatch) => Promise<void>,
  onFailure: ((code: TLivePromptFailure) => void) | undefined,
) {
  return {
    ...createLiveDeliveryQueue(channel, deliver, () => onFailure?.('delivery-failed')),
    ...(onFailure ? { onFailure } : {}),
  };
}
