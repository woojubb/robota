import { createLogger, setGlobalLoggerSink } from '@robota-sdk/agent-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  exitProtocolMode,
  leaveFailedProtocolMode,
  reserveMcpStdout,
} from '../mcp-stdio-output.js';
import { leaveUnreadPipesAtExit, writeWithoutWaiting } from '../unread-pipe.js';

import type { IProtocolOutput } from '../mcp-stdio-output.js';

// On Windows the real one would end the test process at its own exit.
vi.mock(import('../unread-pipe.js'), () => ({
  writeWithoutWaiting: vi.fn(),
  leaveUnreadPipesAtExit: vi.fn(),
}));

type TWritten = (error?: Error | null) => void;

/** The client's end of stdout: the first frame stays unread until the test has it taken or failed. */
let takeFrame: TWritten | undefined;
let said: string[];
let exit: ReturnType<typeof vi.spyOn>;
let output: IProtocolOutput;

beforeEach(() => {
  said = [];
  takeFrame = undefined;
  vi.spyOn(process.stdout, 'write').mockImplementation(((
    _chunk: unknown,
    _encoding: unknown,
    written: TWritten,
  ) => {
    if (takeFrame !== undefined) written();
    else takeFrame = written;
    return false;
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    said.push(String(chunk));
    return true;
  });
  exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  output = reserveMcpStdout();
});
afterEach(() => {
  output.restore();
  vi.restoreAllMocks();
  vi.mocked(leaveUnreadPipesAtExit).mockClear();
  vi.mocked(writeWithoutWaiting).mockReset();
  setGlobalLoggerSink(undefined);
});

const failed = (code: string): Error => Object.assign(new Error(`${code}: write failed`), { code });

function heldTimer() {
  const cancel = vi.fn();
  const startTimer = vi.fn((_pass: () => void, _delayMs: number) => cancel);
  return { cancel, startTimer, pass: () => startTimer.mock.calls[0]![0]() };
}

describe('a mode that speaks a protocol on stdout', () => {
  // In Bun the write that is answered is all there is: the stream itself is left as it was.
  it('writes, once it serves, with the write that does not wait for the client', () => {
    const taken: string[] = [];
    vi.mocked(writeWithoutWaiting).mockImplementation((stream) => {
      const name = stream === process.stdout ? 'stdout' : 'stderr';
      return ((chunk: unknown, _encoding: unknown, written?: TWritten) => {
        taken.push(`${name}: ${String(chunk)}`);
        written?.();
        return true;
      }) as typeof stream.write;
    });
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    output.protocol.write('an early frame');
    process.stdout.write('an early notice');
    expect(takeFrame).toBeDefined();
    expect(said).toEqual(['an early notice']);
    expect(taken).toEqual([]);
    takeFrame!();

    output.startServing('cedar');
    output.protocol.write('a frame');
    process.stdout.write('a notice');
    process.stderr.write('a refusal');
    createLogger('probe').warn('a diagnostic');

    expect(taken).toEqual([
      'stdout: a frame',
      'stderr: a notice',
      'stderr: a refusal',
      expect.stringMatching(/^stderr: \[cedar\] .*a diagnostic\n$/u),
    ]);
    expect(said).toEqual(['an early notice']);
    expect(printed).not.toHaveBeenCalled();
  });
});

describe('what an error says of the client of that output', () => {
  const lose = async (code: string): Promise<void> => {
    const heard = new Promise((resolve) => output.protocol.once('error', resolve));
    output.protocol.write('an answer');
    takeFrame!(failed(code));
    await heard;
  };

  it('is that it closed its end, once a frame was lost to that', async () => {
    // What a process that could not be started says, for one, while the client reads.
    expect(output.readerIsGone(failed('EAGAIN'))).toBe(false);

    await lose('EPIPE');

    expect(output.readerIsGone(failed('EPIPE'))).toBe(true);
    expect(output.readerIsGone(failed('ERR_STREAM_DESTROYED'))).toBe(true);
    expect(output.readerIsGone(failed('EIO'))).toBe(false);
    expect(output.readerIsGone(new Error('no message of the protocol'))).toBe(false);
  });

  it('is not that when the frames were lost for another reason', async () => {
    await lose('EIO');
    expect(output.readerIsGone(failed('EIO'))).toBe(false);
    expect(output.readerIsGone(failed('ERR_STREAM_DESTROYED'))).toBe(false);
  });
});

describe('the exit of a mode that speaks a protocol on stdout', () => {
  it('is 0 and silent once the client has taken everything', async () => {
    const timer = heldTimer();
    output.protocol.write('an answer');
    const done = exitProtocolMode(output, 'MCP', timer.startTimer);
    expect(exit).not.toHaveBeenCalled();

    takeFrame!();
    await done;

    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(timer.cancel).toHaveBeenCalledOnce();
    expect(said).toEqual([]);
  });

  it('is 0 and says so when the client has not read by the limit', async () => {
    const timer = heldTimer();
    output.protocol.write('an answer');
    const done = exitProtocolMode(output, 'ACP', timer.startTimer);

    timer.pass();
    await done;

    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(said).toEqual(['ACP: left output its client had not read after 5 seconds.\n']);
    expect(leaveUnreadPipesAtExit).toHaveBeenCalledBefore(exit);
  });

  it('comes, for a mode that failed, after the client has taken what it is owed', async () => {
    const timer = heldTimer();
    output.protocol.write('an answer');
    const done = leaveFailedProtocolMode(output, 'MCP', timer.startTimer);
    expect(leaveUnreadPipesAtExit).not.toHaveBeenCalled();

    takeFrame!();
    await done;

    expect(timer.cancel).toHaveBeenCalledOnce();
    expect(leaveUnreadPipesAtExit).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
    expect(said).toEqual([]);
  });

  it.each(['EPIPE', 'ECONNRESET', 'EOF', 'EAGAIN', 'ERR_STREAM_DESTROYED'])(
    'is 0 and silent when the client closed its end (%s)',
    async (code) => {
      output.protocol.write('an answer');
      const done = exitProtocolMode(output, 'MCP', heldTimer().startTimer);

      takeFrame!(failed(code));
      await done;

      expect(output.failure()).toBeUndefined();
      expect(exit).toHaveBeenCalledExactlyOnceWith(0);
      expect(said).toEqual([]);
    },
  );

  it('is 1 and gives the reason when the output was lost for another one', async () => {
    output.protocol.write('an answer');
    output.protocol.write('another one, never tried');
    const done = exitProtocolMode(output, 'MCP', heldTimer().startTimer);

    takeFrame!(failed('EIO'));
    await done;

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(said).toEqual(['MCP: could not hand over its last output: EIO: write failed\n']);
  });

  it('is 1 also when that happened before the mode came to its exit', async () => {
    const heard = new Promise((resolve) => output.protocol.once('error', resolve));
    output.protocol.write('an answer');
    takeFrame!(failed('ENOSPC'));
    await heard;

    await exitProtocolMode(output, 'MCP', heldTimer().startTimer);

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(said).toEqual(['MCP: could not hand over its last output: ENOSPC: write failed\n']);
  });
});
