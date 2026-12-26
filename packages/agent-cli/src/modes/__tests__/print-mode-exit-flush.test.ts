import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitAfterFlush } from '../print-mode.js';

function stream(queued: number) {
  const emitter = new EventEmitter() as EventEmitter & {
    writableLength: number;
    write: (chunk: string, cb: () => void) => boolean;
    flush?: () => void;
  };
  emitter.writableLength = queued;
  emitter.write = (_chunk, cb) => {
    emitter.flush = cb;
    return false;
  };
  return emitter;
}

afterEach(() => vi.restoreAllMocks());

describe('print mode exit', () => {
  it('exits only after queued output is handed to the OS, with the run code', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const out = stream(9000);
    const done = exitAfterFlush(3, [out as never]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(exit).not.toHaveBeenCalled();
    out.flush!();
    await done;
    expect(exit).toHaveBeenCalledWith(3);
  });

  it('keeps the run code when the reader closed early', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const out = stream(9000);
    const done = exitAfterFlush(3, [out as never]);
    out.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    await done;
    expect(exit).toHaveBeenCalledWith(3);
  });

  it('exits at once when nothing is queued', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await exitAfterFlush(0, [stream(0) as never]);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('sets a reader that takes its time no limit', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const out = stream(9000);
    const done = exitAfterFlush(0, [out as never]);
    expect(timer).not.toHaveBeenCalled();
    out.flush!();
    await done;
    expect(exit).toHaveBeenCalledWith(0);
  });
});

describe('an exit that gives its reader a limit', () => {
  function heldLimit() {
    const cancel = vi.fn();
    const startTimer = vi.fn((_pass: () => void, _delayMs: number) => cancel);
    return { cancel, startTimer, onLeft: vi.fn(), pass: () => startTimer.mock.calls[0]![0]() };
  }

  it('leaves what is not read by then, says so once, and exits with the same code', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const limit = heldLimit();
    const done = exitAfterFlush(3, [stream(9000) as never], limit);
    expect(limit.startTimer).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 5000);
    expect(limit.onLeft).not.toHaveBeenCalled();
    limit.pass();
    await done;
    expect(limit.onLeft).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledExactlyOnceWith(3);
    expect(limit.onLeft).toHaveBeenCalledBefore(exit);
  });

  it('cancels the limit and says nothing when everything is read first', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const limit = heldLimit();
    const out = stream(9000);
    const done = exitAfterFlush(3, [out as never], limit);
    out.flush!();
    await done;
    expect(limit.cancel).toHaveBeenCalledOnce();
    expect(limit.onLeft).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledExactlyOnceWith(3);
  });

  it('starts no limit when nothing is queued', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const limit = heldLimit();
    await exitAfterFlush(0, [stream(0) as never], limit);
    expect(limit.startTimer).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('starts none for a stream that failed, which never answers a later write', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const limit = heldLimit();
    const failed = Object.assign(stream(9000), { errored: new Error('The reader is gone.') });
    await exitAfterFlush(0, [failed as never], limit);
    expect(limit.startTimer).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });
});
