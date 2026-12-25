import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  acknowledgeSupervisedStartup,
  type ISupervisedReadinessChannel,
} from '../serve-mode.js';

const ID = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';

function channel(): {
  readonly events: EventEmitter;
  readonly sent: { kind: string; id: string }[];
  readonly port: ISupervisedReadinessChannel;
} {
  const events = new EventEmitter();
  const sent: { kind: string; id: string }[] = [];
  return {
    events,
    sent,
    port: {
      send: (message, done) => { sent.push(message); done(null); },
      onMessage: (listener) => { events.on('message', listener); },
      offMessage: (listener) => { events.off('message', listener); },
      onDisconnect: (listener) => { events.on('disconnect', listener); },
      offDisconnect: (listener) => { events.off('disconnect', listener); },
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('supervised serve readiness', () => {
  it('reports the grants it opened and the port it serves them on', async () => {
    const parent = channel();
    const opened = { grants: ['ci'], eventPort: 8123 };
    const result = acknowledgeSupervisedStartup(ID, new AbortController().signal, parent.port, opened);
    expect(parent.sent).toEqual([{ kind: 'ready', id: ID, ...opened }]);
    parent.events.emit('message', { kind: 'ack', id: ID });
    await result;
  });

  it('leaves how long the acknowledgement may take to its launcher, and gives up when that is gone', async () => {
    vi.useFakeTimers();
    const parent = channel();
    const result = acknowledgeSupervisedStartup(ID, new AbortController().signal, parent.port);
    expect(vi.getTimerCount()).toBe(0);
    parent.events.emit('disconnect');
    await expect(result).rejects.toThrow('Supervised launcher closed before acknowledgement.');
  });

  it('does not acknowledge launch after runtime shutdown has begun', async () => {
    const parent = channel();
    const abort = new AbortController();
    const result = acknowledgeSupervisedStartup(ID, abort.signal, parent.port);
    expect(parent.sent).toEqual([{ kind: 'ready', id: ID }]);
    abort.abort();
    parent.events.emit('message', { kind: 'ack', id: ID });
    await expect(result).rejects.toThrow(/stopped during readiness/i);
    expect(parent.sent).toEqual([{ kind: 'ready', id: ID }]);
  });

  it('goes on without a launcher that let go once it had the answer, however late the send is reported done', async () => {
    const parent = channel();
    let sent = (): void => undefined;
    const port: ISupervisedReadinessChannel = {
      ...parent.port,
      send: (message, done) => {
        parent.sent.push(message);
        if (message.kind === 'acknowledged') sent = () => done(null);
        else done(null);
      },
    };
    const result = acknowledgeSupervisedStartup(ID, new AbortController().signal, port);
    parent.events.emit('message', { kind: 'ack', id: ID });
    expect(parent.sent.at(-1)).toEqual({ kind: 'acknowledged', id: ID });
    parent.events.emit('disconnect');
    sent();
    await expect(result).resolves.toBeUndefined();
  });

  it('acknowledges a live runtime exactly once', async () => {
    const parent = channel();
    const result = acknowledgeSupervisedStartup(ID, new AbortController().signal, parent.port);
    parent.events.emit('message', { kind: 'ack', id: ID });
    await expect(result).resolves.toBeUndefined();
    expect(parent.sent).toEqual([
      { kind: 'ready', id: ID },
      { kind: 'acknowledged', id: ID },
    ]);
  });
});
