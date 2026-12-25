import type { TServerMessage } from '@robota-sdk/agent-transport';

/** What one attached surface was sent, and the message of a type as soon as it has arrived. */
export function createSurfaceInbox() {
  const sent: TServerMessage[] = [];
  const arrivals = new Set<(message: TServerMessage) => void>();
  return {
    sent,
    deliver(message: TServerMessage): void {
      sent.push(message);
      for (const arrival of arrivals) arrival(message);
    },
    received<T extends TServerMessage['type']>(
      type: T,
    ): Promise<Extract<TServerMessage, { type: T }>> {
      type TMatch = Extract<TServerMessage, { type: T }>;
      const matches = (message: TServerMessage): message is TMatch => message.type === type;
      const found = sent.find(matches);
      if (found !== undefined) return Promise.resolve(found);
      return new Promise((resolve) => {
        const arrival = (message: TServerMessage): void => {
          if (!matches(message)) return;
          arrivals.delete(arrival);
          resolve(message);
        };
        arrivals.add(arrival);
      });
    },
  };
}
