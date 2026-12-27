import { fork } from 'node:child_process';
import type { TBotCall, TBotResponse } from './telegram-api.js';

export interface ITelegramBroker {
  request: TBotCall;
  close(): Promise<void>;
}

export interface IBotSettings {
  readonly owner: number;
  readonly stateDir: string;
  readonly tokenFile: string;
}

/** The host passes the path alone. The child inherits neither provider credentials nor agent streams. */
export function openTelegramBroker(
  options: IBotSettings,
  worker = new URL('../../../bin/telegram-broker.mjs', import.meta.url),
): ITelegramBroker {
  const child = fork(worker, [String(options.owner), options.tokenFile, options.stateDir], {
    execArgv: [],
    env: {},
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  let stopping = false;
  const pending = new Map<number, (response: TBotResponse) => void>();
  let next = 0;
  const fail = (): void => {
    for (const resolve of pending.values()) resolve({ kind: stopping ? 'unavailable' : 'refused' });
    pending.clear();
  };
  const ready = new Promise<boolean>((resolve) => {
    child.once('message', (message) => resolve(message === 'ready'));
    child.once('error', () => resolve(false));
    child.once('exit', () => resolve(false));
  });
  child.on('message', ({ id, response }: { id: number; response: TBotResponse }) => {
    pending.get(id)?.(response);
    pending.delete(id);
  });
  const closed = new Promise<void>((resolve) => {
    child.on('error', () => {
      fail();
      resolve();
    });
    child.once('exit', () => {
      fail();
      resolve();
    });
  });
  return {
    request: async (request) => {
      if (!(await ready)) return { kind: 'unavailable' };
      return new Promise<TBotResponse>((resolve) => {
        if (!child.connected) return resolve({ kind: stopping ? 'unavailable' : 'refused' });
        const id = ++next;
        pending.set(id, resolve);
        child.send({ id, request }, (error) => {
          if (!error) return;
          pending.delete(id);
          resolve({ kind: 'unavailable' });
        });
      });
    },
    close() {
      stopping = true;
      if (child.connected) child.disconnect();
      return closed;
    },
  };
}
