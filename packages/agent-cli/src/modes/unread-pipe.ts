import { write } from 'node:fs';
import { Writable } from 'node:stream';

type TTerminalStream = NodeJS.WriteStream & { fd: number };

/** What Node keeps on stdout and stderr: internals, so `unread-pipe.test.ts` says when they change. */
interface INodePipe {
  _write?: unknown;
  _writev?: unknown;
  readonly _handle?: { setBlocking?(blocking: boolean): unknown };
}

const thisRuntime = { platform: process.platform, bun: process.versions.bun };

/**
 * The `write` of stdout or stderr that leaves this process running while nobody reads the pipe behind it.
 *
 * On Windows a write to such a pipe waits on the main thread until the reader takes it. Once the pipe is
 * full no timer passes, no signal is heard and not even the end of stdin is seen. Elsewhere, and for a
 * terminal or a file, `stream` is written as before.
 *
 * - Node puts a blocking write on these two sockets alone. Without it they have the write of every other
 *   socket, and one that is under way does not hold `process.exit`.
 * - Bun has no such socket. There the write is the asynchronous one of `node:fs`, which does not hold its
 *   exit either. In Node it would, so the one way cannot serve both.
 */
export function writeWithoutWaiting(
  stream: TTerminalStream,
  runtime: { readonly platform: string; readonly bun?: string } = thisRuntime,
): typeof stream.write {
  if (runtime.platform !== 'win32' || stream.isTTY) return stream.write;
  if (runtime.bun === undefined) {
    const pipe = stream as INodePipe;
    if (Object.hasOwn(pipe, '_write') && typeof pipe._handle?.setBlocking === 'function') {
      delete pipe._write;
      delete pipe._writev;
      pipe._handle.setBlocking(false);
    }
    return stream.write;
  }
  const { fd } = stream;
  stream._write = (chunk: Buffer | string, encoding, written) => {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk;
    const writeFrom = (start: number): void =>
      write(fd, bytes, start, bytes.length - start, null, (error, count) => {
        if (error !== null) written(error);
        else if (start + count < bytes.length) writeFrom(start + count);
        else written();
      });
    writeFrom(0);
  };
  stream._writev = undefined;
  // Bun's own `write` does not come to `_write`.
  return Writable.prototype.write as typeof stream.write;
}
