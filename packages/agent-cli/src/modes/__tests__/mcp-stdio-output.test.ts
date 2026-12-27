import { PassThrough, Writable } from 'node:stream';

import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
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
let capture: ReturnType<typeof vi.spyOn>;
let takeFrame: TWritten | undefined;
let said: string[];
let exit: ReturnType<typeof vi.spyOn>;
let output: IProtocolOutput;

beforeEach(() => {
  said = [];
  takeFrame = undefined;
  capture = vi.spyOn(process.stdout, 'write').mockImplementation(((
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

describe('an MCP client that keeps asking without reading', () => {
  it('keeps the listeners bounded and still hands the answers over in order', async () => {
    const carrier = new StdioServerTransport(new PassThrough(), output.protocol);
    await carrier.start();
    const errors = output.protocol.listenerCount('error');
    const ids = Array.from({ length: 40 }, (_, id) => id);
    const sent = ids.map((id) => carrier.send({
      jsonrpc: '2.0', id, result: { text: 'x'.repeat(8192) },
    }));
    const pending = output.protocol.listenerCount('drain');
    const listeners = output.protocol.listenerCount('error');
    takeFrame!();
    await Promise.all(sent);
    await carrier.close();

    expect(pending).toBeLessThanOrEqual(1);
    expect(listeners).toBeLessThanOrEqual(errors + 1);
    expect(capture.mock.calls.map(([line]) =>
      (JSON.parse(String(line)) as { id: number }).id,
    )).toEqual(ids);
  });

  it('fails the carrier on overflow while the first write is still held', async () => {
    const carrier = new StdioServerTransport(new PassThrough(), output.protocol);
    await carrier.start();
    const text = 'x'.repeat(1024 * 1024);
    const answers = Array.from({ length: 20 }, (_, id) =>
      carrier.send({ jsonrpc: '2.0', id, result: { text } }),
    );
    const pending = output.protocol.writableLength;
    takeFrame!();
    const results = await Promise.allSettled(answers);
    await carrier.close();

    expect(results.some((result) => result.status === 'rejected')).toBe(true);
    expect(pending).toBeLessThan(text.length * answers.length);
    expect(output.failure()?.message).toContain('unread');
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

  it('installs the Windows exit listener only after the last diagnostic flush', async () => {
    const diagnostic = Promise.withResolvers<void>();
    let finish!: () => void;
    const stderr = new Writable({
      write(line, _encoding, done) {
        if (line.length === 0) return done();
        finish = done;
        diagnostic.resolve();
      },
    });
    vi.spyOn(process, 'stderr', 'get').mockReturnValue(stderr as typeof process.stderr);
    output.protocol.write('answer');
    const done = exitProtocolMode(output, 'MCP', heldTimer().startTimer);
    takeFrame!(failed('EIO'));
    await diagnostic.promise;
    const early = vi.mocked(leaveUnreadPipesAtExit).mock.calls.length;
    finish();
    await done;
    expect(early).toBe(0);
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
    // The entry still has the failure reason to write before installing the exit listener.
    expect(leaveUnreadPipesAtExit).not.toHaveBeenCalled();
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
