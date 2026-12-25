/**
 * Lets a test follow a process it did not start itself, such as the program a shell command, a hook
 * or a scheduled task runs. The program connects to a loopback server the test holds: the connection
 * says it started, an answer says it still runs, and the end of the connection, which the operating
 * system brings about however the process ended, says it is gone.
 *
 * Test-only: exported via `@robota-sdk/agent-core/testing`; never imported by runtime code.
 */

import { createServer } from 'node:net';

import type { AddressInfo, Socket } from 'node:net';

/** One process that runs a beacon's program. */
export interface IBeaconProcess {
  readonly pid: number;
  /** Settles once the process is gone and can do nothing more. */
  readonly gone: Promise<void>;
  /** Settles once the process has answered; rejects if it is gone instead. */
  answers(): Promise<void>;
  /** Lets the process end by itself, with exit code 0. */
  release(): void;
}

export interface IChildBeacon {
  /**
   * Program text for `node`, as a CommonJS or an ES module. It connects and then stays until it is
   * released or killed, or until the test itself is gone. Code a test puts before it, such as a signal
   * handler, is in force by the time the test hears from the process.
   */
  readonly program: string;
  /** The next process that connects; each call takes one, in the order they started. */
  next(): Promise<IBeaconProcess>;
  /** Releases every process still connected, waits until they are gone and stops listening. */
  close(): Promise<void>;
}

const ASK = '?';
const RELEASE = '!';
const ANSWER = '.';

const program = (port: number): string => `
const beacon = process.getBuiltinModule('node:net').connect(${port}, '127.0.0.1');
beacon.on('connect', () => beacon.write(process.pid + '\\n'));
beacon.on('data', (asked) => {
  for (const one of String(asked)) one === '${RELEASE}' ? process.exit(0) : beacon.write('${ANSWER}');
});
beacon.on('error', () => undefined);
beacon.on('close', () => process.exit(1));
`;

interface IDeferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
}

function deferred<T>(): IDeferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onValue, onError) => {
    resolve = onValue;
    reject = onError;
  });
  return { promise, resolve, reject };
}

/** Calls `onStarted` once the process behind `socket` has said which one it is. */
function follow(socket: Socket, onStarted: (process: IBeaconProcess) => void): void {
  let text = '';
  let started = false;
  const asked: IDeferred<void>[] = [];
  const gone = new Promise<void>((resolve) => {
    socket.once('close', () => {
      for (const one of asked.splice(0)) one.reject(new Error('The process is gone.'));
      resolve();
    });
  });
  // A killed process resets its connection; its end is what `close` reports.
  socket.on('error', () => undefined);
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    if (started) {
      for (const one of asked.splice(0, chunk.length)) one.resolve();
      return;
    }
    text += chunk;
    if (!text.endsWith('\n')) return;
    started = true;
    onStarted({
      pid: Number(text),
      gone,
      answers: () => {
        if (socket.destroyed) return Promise.reject(new Error('The process is gone.'));
        const answer = deferred<void>();
        asked.push(answer);
        socket.write(ASK);
        return answer.promise;
      },
      release: () => {
        if (!socket.destroyed) socket.write(RELEASE);
      },
    });
  });
}

export async function openChildBeacon(): Promise<IChildBeacon> {
  const running = new Set<IBeaconProcess>();
  const unclaimed: IBeaconProcess[] = [];
  const waiting: IDeferred<IBeaconProcess>[] = [];
  let closing = false;
  const server = createServer((socket) => {
    follow(socket, (process) => {
      // It connected before the beacon stopped listening and says only now which one it is.
      if (closing) return process.release();
      running.add(process);
      void process.gone.then(() => running.delete(process));
      const next = waiting.shift();
      if (next) next.resolve(process);
      else unclaimed.push(process);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    program: program((server.address() as AddressInfo).port),
    next: () => {
      const process = unclaimed.shift();
      if (process) return Promise.resolve(process);
      const next = deferred<IBeaconProcess>();
      waiting.push(next);
      return next.promise;
    },
    close: async () => {
      closing = true;
      const closed = new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      for (const process of running) process.release();
      await closed;
      for (const one of waiting.splice(0)) one.reject(new Error('The beacon was closed.'));
    },
  };
}
