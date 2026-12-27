import { write } from 'node:fs';
import { Writable } from 'node:stream';

import * as koffi from 'koffi';

import { isSubagentWorkerModeArgv } from '@robota-sdk/agent-subagent-runner';
import { hasServeOption } from '../utils/cli-args.js';
import { optionArgv } from '../utils/option-argv.js';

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
 * terminal, `stream` is written as before. So is a file in Node, where only a pipe has such a write.
 *
 * - Node puts a blocking write on these two sockets alone. Without it they have the write of every other
 *   socket, and one that is under way does not hold `process.exit`.
 * - Bun has no such socket. There the write is the asynchronous one of `node:fs`, which does not hold its
 *   exit either. In Node it would, so the one way cannot serve both. A file is written that way too: its
 *   writes are done in order, but no longer by the time `write` returns, so an exit has to flush them.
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

/** The slice of koffi this module uses; tests supply a fake so that the test process lives on. */
interface IProcessEndKoffi {
  load(path: string): { func(declaration: string): (...args: unknown[]) => unknown };
}

function endAfterCleanup(code: number, native: IProcessEndKoffi): void {
  const kernel = native.load('kernel32.dll');
  const self = kernel.func('intptr_t __stdcall GetCurrentProcess()')();
  kernel.func('bool __stdcall TerminateProcess(intptr_t process, uint32_t code)')(self, code);
}

function hasWindowsServePipes(argv: readonly string[], platform: string): boolean {
  return platform === 'win32' && hasServeOption(argv) && !isSubagentWorkerModeArgv(optionArgv(argv));
}

/** A startup refusal calls process.exit directly, so the event loop never gets a beforeExit event. */
export function exitDuringStartup(
  code: number,
  argv: readonly string[] = process.argv.slice(2),
  platform: string = process.platform,
): never {
  if (hasWindowsServePipes(argv, platform)) leaveUnreadPipesAtExit(platform);
  process.exit(code);
}

/**
 * Only the executables own a natural exit. A serve host drains its event loop, including pending
 * writes, without calling process.exit. If another beforeExit listener adds work, put the finalizer
 * last again when that work drains so that any new exit cleanup still runs.
 */
export function leaveServePipesWhenIdle(argv: readonly string[], platform: string = process.platform): void {
  if (!hasWindowsServePipes(argv, platform)) return;
  const end = (code: number) => endAfterCleanup(code, koffi);
  process.on('beforeExit', () => {
    process.off('exit', end);
    process.once('exit', end);
  });
}

/**
 * Have the coming `process.exit` leave what nobody has read in the pipes of stdout and stderr, where
 * their reader still finds it. Call it last before that exit.
 *
 * On Windows the exit of a process unloads its libraries, and koffi flushes both streams when it is
 * unloaded. Such a flush waits until the reader has taken every byte a pipe holds, which may be never.
 * So this process ends itself once the listeners of `exit` have run, before anything is unloaded.
 */
export function leaveUnreadPipesAtExit(
  platform: string = process.platform,
  native: IProcessEndKoffi = koffi,
): void {
  if (platform !== 'win32') return;
  process.once('exit', (code) => endAfterCleanup(code, native));
}
