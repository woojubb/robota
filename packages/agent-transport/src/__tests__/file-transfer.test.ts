import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import {
  FILE_CREDIT_WINDOW,
  receiveFileOverChannel,
  sendFileOverChannel,
  type IFileSink,
  type IFileSource,
  type TFileAdmission,
} from '../node/file-transfer.js';
import { UNHELD_LIMITS, refusalOf } from './unheld-limits.js';

import type { IFileFrameChannel, IFileOffer } from '@robota-sdk/agent-interface/session-mobility';

/**
 * Two ends of an in-memory channel. Frames arrive asynchronously, in order; `sent` records one side.
 * `idle` settles once no frame is on its way and none is sent in answer to the last one.
 */
function channelPair(): {
  a: IFileFrameChannel & { sent: string[] };
  b: IFileFrameChannel;
  idle: () => Promise<void>;
} {
  type TEnd = IFileFrameChannel & {
    sent: string[];
    frames: Set<(frame: string) => void>;
    closes: Set<() => void>;
    closed: boolean;
    other?: TEnd;
  };
  let onTheWay = 0;
  const make = (): TEnd => {
    const end: TEnd = {
      sent: [],
      frames: new Set(),
      closes: new Set(),
      closed: false,
      send(frame) {
        if (end.closed) throw new Error('closed');
        end.sent.push(frame);
        const other = end.other!;
        onTheWay += 1;
        setImmediate(() => {
          onTheWay -= 1;
          if (!other.closed) for (const handler of other.frames) handler(frame);
        });
      },
      onFrame(handler) {
        end.frames.add(handler);
        return () => end.frames.delete(handler);
      },
      onClose(handler) {
        end.closes.add(handler);
        return () => end.closes.delete(handler);
      },
      close() {
        for (const side of [end, end.other!]) {
          if (side.closed) continue;
          side.closed = true;
          setImmediate(() => {
            for (const handler of side.closes) handler();
          });
        }
      },
    };
    return end;
  };
  const a = make();
  const b = make();
  a.other = b;
  b.other = a;
  // Immediates run in order, each after everything the one before it set off, so once this one runs
  // the answers to the frames delivered so far are themselves on their way.
  const idle = async (): Promise<void> => {
    do await new Promise((resolve) => setImmediate(resolve));
    while (onTheWay > 0);
  };
  return { a, b, idle };
}

/** Settles when the other end sends `end` its next frame. */
function nextFrame(end: IFileFrameChannel): Promise<void> {
  return new Promise((resolve) => end.onFrame(() => resolve()));
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function sourceOf(bytes: Buffer, pieces = 7_000): IFileSource {
  return {
    size: bytes.length,
    async *read() {
      for (let at = 0; at < bytes.length; at += pieces) yield bytes.subarray(at, at + pieces);
    },
  };
}

function memorySink(): IFileSink & { written: Buffer[]; state: 'open' | 'kept' | 'discarded' } {
  const sink = {
    written: [] as Buffer[],
    state: 'open' as 'open' | 'kept' | 'discarded',
    write: async (chunk: Uint8Array) => {
      sink.written.push(Buffer.from(chunk));
    },
    commit: async () => {
      sink.state = 'kept';
      return '/quarantine/file';
    },
    discard: async () => {
      sink.state = 'discarded';
    },
  };
  return sink;
}

function offerFor(bytes: Buffer, over: Partial<IFileOffer> = {}): IFileOffer {
  return { transferId: 't1', name: 'data.bin', size: bytes.length, sha256: sha256(bytes), ...over };
}

describe('file carrier', () => {
  it('moves a file the receiver admits, verified whole', async () => {
    const bytes = Buffer.from(Array.from({ length: 100_000 }, (_, i) => i % 251));
    const { a, b } = channelPair();
    const sink = memorySink();
    const offers: IFileOffer[] = [];
    const [sent, received] = await Promise.all([
      sendFileOverChannel({ channel: a, offer: offerFor(bytes), source: sourceOf(bytes) }),
      receiveFileOverChannel({
        channel: b,
        admit: async (offer) => {
          offers.push(offer);
          return { sink };
        },
      }),
    ]);
    expect(sent).toEqual({ ok: true });
    expect(received).toMatchObject({ ok: true, location: '/quarantine/file' });
    expect(Buffer.concat(sink.written).equals(bytes)).toBe(true);
    expect(sink.state).toBe('kept');
    expect(offers).toEqual([offerFor(bytes)]);
  });

  it('sends no content before the receiver answers, and nothing at all when it refuses', async () => {
    const bytes = Buffer.from('secret-ish');
    const { a, b } = channelPair();
    const [sent, received] = await Promise.all([
      sendFileOverChannel({ channel: a, offer: offerFor(bytes), source: sourceOf(bytes) }),
      receiveFileOverChannel({
        channel: b,
        admit: async (): Promise<TFileAdmission> => ({ refused: 'declined' }),
      }),
    ]);
    expect(sent).toMatchObject({ ok: false, reason: 'declined' });
    expect(received).toMatchObject({ ok: false, reason: 'declined' });
    expect(a.sent.map((frame) => (JSON.parse(frame) as { t: string }).t)).toEqual(['file-offer']);
  });

  it('refuses an offer over the size limit without asking anyone', async () => {
    const bytes = Buffer.alloc(2_000);
    const { a, b } = channelPair();
    let asked = false;
    const [sent, received] = await Promise.all([
      sendFileOverChannel({ channel: a, offer: offerFor(bytes), source: sourceOf(bytes) }),
      receiveFileOverChannel({
        channel: b,
        maxBytes: 1_000,
        admit: async () => {
          asked = true;
          return { sink: memorySink() };
        },
      }),
    ]);
    expect(asked).toBe(false);
    expect(sent).toMatchObject({ ok: false, reason: 'too-large' });
    expect(received).toMatchObject({ ok: false, reason: 'too-large' });
  });

  it('discards content that does not match the offered hash', async () => {
    const bytes = Buffer.from('the real content');
    const { a, b } = channelPair();
    const sink = memorySink();
    const [sent, received] = await Promise.all([
      sendFileOverChannel({
        channel: a,
        offer: offerFor(bytes, { sha256: sha256(Buffer.from('something else')) }),
        source: sourceOf(bytes),
      }),
      receiveFileOverChannel({ channel: b, admit: async () => ({ sink }) }),
    ]);
    expect(received).toMatchObject({ ok: false, reason: 'integrity' });
    expect(sent).toMatchObject({ ok: false, reason: 'integrity' });
    expect(sink.state).toBe('discarded');
  });

  it('discards a transfer the sender abandons midway', async () => {
    const bytes = Buffer.alloc(200_000, 1);
    const { a, b } = channelPair();
    const sink = memorySink();
    const source: IFileSource = {
      size: bytes.length,
      async *read() {
        yield bytes.subarray(0, 50_000);
        throw new Error('disk went away');
      },
    };
    const [sent, received] = await Promise.all([
      sendFileOverChannel({ channel: a, offer: offerFor(bytes), source }),
      receiveFileOverChannel({ channel: b, admit: async () => ({ sink }) }),
    ]);
    expect(sent.ok).toBe(false);
    expect(received).toMatchObject({ ok: false, reason: 'closed' });
    expect(sink.state).toBe('discarded');
  });

  it('keeps no more than the credit window in flight', async () => {
    const bytes = Buffer.alloc(40 * 1024 * 16, 7);
    const { a, b, idle } = channelPair();
    const stalled = Promise.withResolvers<void>();
    const writing = Promise.withResolvers<void>();
    const sink: IFileSink = {
      // The receiver's disk stalls on the first write.
      write: async () => {
        writing.resolve();
        await stalled.promise;
      },
      commit: async () => '/q',
      discard: async () => undefined,
    };
    const sending = sendFileOverChannel({
      channel: a,
      offer: offerFor(bytes),
      source: sourceOf(bytes),
    });
    const receiving = receiveFileOverChannel({ channel: b, admit: async () => ({ sink }) });
    await writing.promise;
    await idle();
    const chunks = a.sent.filter((frame) => frame.includes('"file-chunk"')).length;
    expect(chunks).toBe(FILE_CREDIT_WINDOW);
    stalled.resolve();
    await expect(sending).resolves.toEqual({ ok: true });
    await expect(receiving).resolves.toMatchObject({ ok: true });
  });

  it('ends a transfer whose sender ignores its credit', async () => {
    const { a, b, idle } = channelPair();
    const bytes = Buffer.alloc(10);
    const stored = Promise.withResolvers<void>();
    const receiving = receiveFileOverChannel({
      channel: b,
      admit: async () => ({
        sink: {
          write: () => stored.promise,
          commit: async () => '',
          discard: async () => undefined,
        },
      }),
    });
    const accepted = nextFrame(a);
    a.send(JSON.stringify({ t: 'file-offer', ...offerFor(bytes, { size: 10 * 1024 * 1024 }) }));
    await accepted;
    for (let seq = 0; seq < FILE_CREDIT_WINDOW + 5; seq += 1) {
      a.send(JSON.stringify({ t: 'file-chunk', seq, data: Buffer.alloc(16).toString('base64') }));
    }
    await idle();
    stored.resolve();
    await expect(receiving).resolves.toMatchObject({ ok: false, reason: 'protocol' });
  });

  it('passes on a refusal detail only as printable text', async () => {
    const bytes = Buffer.from('x');
    const { a, b } = channelPair();
    b.onFrame(() => {
      b.send(
        JSON.stringify({ t: 'file-refuse', reason: 'declined', detail: 'no\u001b[2J‮thanks' }),
      );
    });
    const sent = await sendFileOverChannel({
      channel: a,
      offer: offerFor(bytes),
      source: sourceOf(bytes),
    });
    expect(sent).toMatchObject({ ok: false, reason: 'declined' });
    const detail = sent.ok ? '' : (sent.detail ?? '');
    expect(detail).toContain('thanks');
    expect([...detail].some((char) => (char.codePointAt(0) ?? 0) < 0x20)).toBe(false);
    expect(detail).not.toContain('‮');
  });

  it('ends a transfer that sends an empty chunk', async () => {
    const { a, b } = channelPair();
    const bytes = Buffer.alloc(10);
    const sink = memorySink();
    const receiving = receiveFileOverChannel({ channel: b, admit: async () => ({ sink }) });
    const accepted = nextFrame(a);
    a.send(JSON.stringify({ t: 'file-offer', ...offerFor(bytes) }));
    await accepted;
    a.send(JSON.stringify({ t: 'file-chunk', seq: 0, data: '' }));
    await expect(receiving).resolves.toMatchObject({ ok: false, reason: 'protocol' });
    expect(sink.state).toBe('discarded');
  });
});

describe('the limits a caller sets on a transfer', () => {
  const file = Buffer.from('content');
  const offer: IFileOffer = {
    transferId: 'transfer',
    name: 'a.txt',
    size: file.length,
    sha256: sha256(file),
  };

  it.each(
    (['idleMs', 'decisionMs'] as const).flatMap((option) =>
      UNHELD_LIMITS.map((ms) => [option, ms] as const),
    ),
  )('refuses to send with %s %d: nothing is offered and the channel closes', async (option, ms) => {
    const { a, b } = channelPair();
    const close = vi.spyOn(a, 'close');
    const read = vi.fn();
    b.onFrame(() => b.close()); // an offer that does go out is not left waiting for an answer
    await expect(
      sendFileOverChannel({ channel: a, offer, source: { size: file.length, read }, [option]: ms }),
    ).rejects.toThrow(refusalOf(option, ms));
    expect(close).toHaveBeenCalledOnce();
    expect(a.sent).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it.each(UNHELD_LIMITS)('refuses to receive with idleMs %d and closes the channel', async (ms) => {
    const { a, b } = channelPair();
    const close = vi.spyOn(b, 'close');
    const admit = vi.fn();
    const receiving = receiveFileOverChannel({ channel: b, admit, idleMs: ms });
    expect(close).toHaveBeenCalledOnce();
    a.close(); // a transfer that did begin ends here, as one whose sender left
    await expect(receiving).rejects.toThrow(refusalOf('idleMs', ms));
    expect(admit).not.toHaveBeenCalled();
  });
});
