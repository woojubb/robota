import { EventEmitter, once } from 'node:events';

import { vi } from 'vitest';

import { createOutboundDelivery } from '../outbound-delivery.js';

import type { TOutboundDeliver } from '../outbound-delivery.js';
import type { TServerMessage } from '../wire-messages.js';

/** What one connection delivers to its client, in order. */
export interface IRecordedFrames {
  readonly sent: TServerMessage[];
  readonly deliver: TOutboundDeliver;
  /** Settles with `sent` once it holds `count` frames. */
  received(count: number): Promise<TServerMessage[]>;
}

export function recordFrames(): IRecordedFrames {
  const sent: TServerMessage[] = [];
  const arrivals = new EventEmitter();
  return {
    sent,
    deliver: createOutboundDelivery((message) => {
      sent.push(message);
      arrivals.emit('frame');
    }, vi.fn()),
    received: async (count) => {
      while (sent.length < count) await once(arrivals, 'frame');
      return sent;
    },
  };
}
