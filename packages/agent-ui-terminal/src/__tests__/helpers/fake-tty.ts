/**
 * The two ends of a terminal for tests that render through Ink's own interactive path. Both say when
 * something reached them, so a test follows the write or the listener it is about and never a duration.
 */

import { EventEmitter } from 'node:events';

/** What Ink writes to: it keeps every write, and `until` settles in the write that makes it true. */
export class FakeTtyStdout extends EventEmitter {
  readonly isTTY = true;
  readonly destroyed = false;
  readonly writable = true;
  readonly writableEnded = false;
  readonly writableLength = 0;
  readonly writableNeedDrain = false;
  readonly writes: string[] = [];

  constructor(
    readonly columns = 80,
    readonly rows = 24,
  ) {
    super();
  }

  write = (chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
    const callback = rest.find((argument) => typeof argument === 'function') as
      ((error?: Error | null) => void) | undefined;
    this.writes.push(String(chunk));
    callback?.(null);
    this.emit('written');
    return true;
  };

  /** Everything written, from the write at `index` on. */
  stream(index = 0): string {
    return this.writes.slice(index).join('');
  }

  until(holds: () => boolean): Promise<void> {
    return new Promise((resolve) => {
      const check = (): void => {
        if (!holds()) return;
        this.off('written', check);
        resolve();
      };
      this.on('written', check);
      check();
    });
  }

  asInkStdout(): NodeJS.WriteStream {
    return this as unknown as NodeJS.WriteStream;
  }
}

/** What Ink reads from: `listening` settles once a key typed now reaches Ink. */
export class FakeTtyStdin extends EventEmitter {
  readonly isTTY = true;
  private pending: string | null = null;
  readonly listening: Promise<void>;

  constructor() {
    super();
    this.listening = new Promise((resolve) => {
      this.on('newListener', (event) => {
        if (event === 'readable') resolve();
      });
    });
  }

  setEncoding(): void {}
  setRawMode(): void {}
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}

  read(): string | null {
    const data = this.pending;
    this.pending = null;
    return data;
  }

  send(data: string): void {
    this.pending = data;
    this.emit('readable');
    this.emit('data', data);
  }

  asInkStdin(): NodeJS.ReadStream {
    return this as unknown as NodeJS.ReadStream;
  }
}
