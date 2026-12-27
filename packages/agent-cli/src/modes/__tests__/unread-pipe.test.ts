import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Writable } from 'node:stream';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { makeCanonicalTempDir } from '../../__tests__/helpers/temporary-directory.js';
import { exitDuringStartup, leaveUnreadPipesAtExit, leaveServePipesWhenIdle, writeWithoutWaiting } from '../unread-pipe.js';

type TStream = Parameters<typeof writeWithoutWaiting>[0];

const blocks = (): never => {
  throw new Error('This write waits for the reader.');
};

/** A stream as Node sets stdout up on Windows: a write of its own hides the one every socket has. */
function nodePipe() {
  const taken: string[] = [];
  const setBlocking = vi.fn();
  class Socket extends Writable {
    readonly _handle = { setBlocking };
    override _write(chunk: Buffer, _encoding: string, written: () => void): void {
      taken.push(String(chunk));
      written();
    }
  }
  const stream = Object.assign(new Socket(), { _write: blocks, _writev: null });
  return { stream: stream as unknown as TStream, setBlocking, taken };
}

/** One as Bun sets it up: its `write` goes around `_write` and has no socket behind it. */
function bunStream(access: 'r' | 'w') {
  const directory = makeCanonicalTempDir('robota-unread-pipe-');
  const path = join(directory, 'written');
  writeFileSync(path, '');
  const fd = openSync(path, access);
  onTestFinished(() => {
    closeSync(fd);
    rmSync(directory, { recursive: true, force: true });
  });
  const stream = Object.assign(new Writable({ write: blocks }), { fd, write: blocks });
  return { stream: stream as unknown as TStream, path };
}

const writeTo = (stream: TStream, write: TStream['write'], text: string) =>
  new Promise<Error | null | undefined>((resolve) => write.call(stream, text, 'utf8', resolve));

describe('a write to an unread pipe on Windows', () => {
  it('is in Node the one of every other socket', async () => {
    const { stream, setBlocking, taken } = nodePipe();

    const write = writeWithoutWaiting(stream, { platform: 'win32' });
    expect(await writeTo(stream, write, 'a frame')).toBeFalsy();

    expect(taken).toEqual(['a frame']);
    expect(setBlocking).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('finds in this Node what it takes away', async () => {
    const report =
      'const { stdout } = process; process.send([Object.hasOwn(stdout, "_write"), ' +
      'typeof Object.getPrototypeOf(stdout)._write, typeof stdout._handle.setBlocking]);';
    const child = spawn(process.execPath, ['-e', report], {
      stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    });
    const said = await new Promise((resolve, reject) => {
      child.once('message', resolve).once('error', reject);
      child.once('close', () => reject(new Error('It ended without a report.')));
    });

    expect(said).toEqual([process.platform === 'win32', 'function', 'function']);
  });

  it('is in Bun the asynchronous one of the descriptor, in order', async () => {
    const { stream, path } = bunStream('w');

    const write = writeWithoutWaiting(stream, { platform: 'win32', bun: '1' });
    const written = ['one ', 'two ', 'three'].map((text) => writeTo(stream, write, text));
    await Promise.all(written);

    expect(readFileSync(path, 'utf8')).toBe('one two three');
  });

  it('says in Bun why it failed', async () => {
    const { stream } = bunStream('r');
    stream.on('error', () => undefined);

    const write = writeWithoutWaiting(stream, { platform: 'win32', bun: '1' });

    expect(await writeTo(stream, write, 'a frame')).toMatchObject({ syscall: 'write' });
  });

  it.each([
    ['on another platform', { platform: 'linux' }, false],
    ['on another platform in Bun', { platform: 'darwin', bun: '1' }, false],
    ['to a terminal', { platform: 'win32' }, true],
  ])('is left as it is %s', (_where, runtime, isTTY) => {
    const { stream, setBlocking } = nodePipe();
    stream.isTTY = isTTY;
    const own = stream.write;

    expect(writeWithoutWaiting(stream, runtime)).toBe(own);

    expect(Object.hasOwn(stream, '_write')).toBe(true);
    expect(setBlocking).not.toHaveBeenCalled();
  });
});

describe('an exit past an unread pipe', () => {
  function heldExit(platform: string) {
    const once = vi.spyOn(process, 'once').mockReturnValue(process);
    onTestFinished(() => once.mockRestore());
    const called: unknown[][] = [];
    const func = (declaration: string) => {
      const name = /(\w+)\(/u.exec(declaration)![1];
      return (...args: unknown[]) => {
        called.push([name, ...args]);
        return -1;
      };
    };
    leaveUnreadPipesAtExit(platform, { load: () => ({ func }) });
    return { once, called };
  }

  it('ends the process on Windows with the code of the exit, and not before it', () => {
    const { once, called } = heldExit('win32');
    expect(once).toHaveBeenCalledExactlyOnceWith('exit', expect.any(Function));
    expect(called).toEqual([]);

    (once.mock.calls[0]![1] as (code: number) => void)(3);

    expect(called).toEqual([['GetCurrentProcess'], ['TerminateProcess', -1, 3]]);
  });

  it('arms a natural serve exit only once the event loop and its pending writes have drained', () => {
    const on = vi.spyOn(process, 'on').mockReturnValue(process);
    const once = vi.spyOn(process, 'once').mockReturnValue(process);
    const off = vi.spyOn(process, 'off').mockReturnValue(process);
    onTestFinished(() => { vi.restoreAllMocks(); });
    leaveServePipesWhenIdle(['--serve'], 'linux');
    leaveServePipesWhenIdle(['-p', '--', '--serve'], 'win32');
    leaveServePipesWhenIdle(['--goal', '--serve'], 'win32');
    leaveServePipesWhenIdle(['--__agent-subagent-worker', '--serve'], 'win32');
    leaveServePipesWhenIdle(['doctor'], 'win32');
    expect(on).not.toHaveBeenCalled();

    leaveServePipesWhenIdle(['--serve', '--no-session-persistence'], 'win32');
    expect(on).toHaveBeenCalledExactlyOnceWith('beforeExit', expect.any(Function));
    expect(once).not.toHaveBeenCalled();
    const idle = on.mock.calls[0]![1] as (code: number) => void;
    idle(0);
    const end = once.mock.calls[0]![1];
    idle(0);
    expect(off).toHaveBeenLastCalledWith('exit', end);
    expect(once).toHaveBeenLastCalledWith('exit', end);
  });

  it('leaves the original status on direct serve refusals without waiting for the launcher to read', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const once = vi.spyOn(process, 'once').mockReturnValue(process);
    onTestFinished(() => { vi.restoreAllMocks(); });
    exitDuringStartup(2, ['--serve'], 'linux');
    exitDuringStartup(2, ['--goal', '--serve'], 'win32');
    exitDuringStartup(2, ['-p', '--', '--serve'], 'win32');
    exitDuringStartup(2, ['doctor'], 'win32');
    expect(once).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledTimes(4);

    exit.mockClear();
    exitDuringStartup(1, ['--serve', '--output-style', 'missing-style'], 'win32');
    expect(once).toHaveBeenCalledExactlyOnceWith('exit', expect.any(Function));
    expect(once).toHaveBeenCalledBefore(exit);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('is an ordinary one elsewhere', () => {
    expect(heldExit('linux').once).not.toHaveBeenCalled();
  });
});
