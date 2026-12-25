import { WebSocket } from 'ws';

import type { TServerMessage } from '../../index';

type TFrame<T extends TServerMessage['type']> = Extract<TServerMessage, { type: T }>;

export interface IWsTestClient {
  readonly ws: WebSocket;
  /** Every text frame so far, decoded. */
  readonly received: TServerMessage[];
  readonly opened: Promise<void>;
  readonly closed: Promise<{ code: number; reason: string }>;
  ofType<T extends TServerMessage['type']>(type: T, from?: number): TFrame<T>[];
  /**
   * Settles with the frames of one type, counted from `from`, once `count` of them have arrived.
   * Rejects if the socket closes first.
   */
  next<T extends TServerMessage['type']>(
    type: T,
    options?: { from?: number; count?: number },
  ): Promise<TFrame<T>[]>;
  send(message: object): void;
  close(): Promise<void>;
}

/** Listens before the socket opens: the server sends its first frames as the connection lands. */
export function openWsClient(port: number | undefined, query = ''): IWsTestClient {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/${query}`);
  const received: TServerMessage[] = [];
  const arrivals = new Set<() => void>();
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    received.push(JSON.parse(String(data)) as TServerMessage);
    for (const arrived of arrivals) arrived();
  });
  const opened = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.on('error', reject);
  });
  // A caller that only awaits frames or the close leaves a connect failure to those.
  opened.catch(() => undefined);
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() })),
  );
  const ofType = <T extends TServerMessage['type']>(type: T, from = 0): TFrame<T>[] =>
    received.slice(from).filter((m): m is TFrame<T> => m.type === type);

  return {
    ws,
    received,
    opened,
    closed,
    ofType,
    next: <T extends TServerMessage['type']>(
      type: T,
      { from = 0, count = 1 }: { from?: number; count?: number } = {},
    ): Promise<TFrame<T>[]> =>
      new Promise((resolve, reject) => {
        const check = (): void => {
          const frames = ofType(type, from);
          if (frames.length < count) return;
          arrivals.delete(check);
          resolve(frames);
        };
        arrivals.add(check);
        check();
        void closed.then(({ code }) =>
          reject(new Error(`socket closed (${code}) before ${count} ${type} frame(s)`)),
        );
      }),
    send: (message) => ws.send(JSON.stringify(message)),
    close: async () => {
      ws.close();
      await closed;
    },
  };
}
