// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ISayInput } from '../../../shared/contract';
import { CallError } from '../client';
import { openKept } from '../kept';
import { createOutbox } from '../outbox';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const MINUTE = 60_000;

function open(say: (words: ISayInput) => Promise<{ rev: number }>) {
  const said = vi.fn(say);
  const seen = { sent: 0, out: 0 };
  const outbox = createOutbox({
    kept: openKept('p1'),
    say: said,
    changed: () => undefined,
    sent: () => (seen.sent += 1),
    signedOut: () => (seen.out += 1),
  });
  outbox.begin();
  return { outbox, said, seen, words: () => outbox.words() };
}
const taken = async () => ({ rev: 12 });

describe('words on their way', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => void vi.useRealTimers());

  it('shows words at once and sends them one after the other, in their order', async () => {
    const { outbox, said, seen, words } = open(taken);
    outbox.add('first');
    outbox.add('second');
    expect(words().map(({ text }) => text)).toEqual(['first', 'second']);
    await tick(0);
    expect(said.mock.calls.map(([{ text }]) => text)).toEqual(['first', 'second']);
    expect(seen.sent).toBe(2);
    expect(openKept('p1').read().words).toEqual([]);
  });

  it('sends the same message again under its id, however often the network fails', async () => {
    let left = 4;
    const { outbox, said, words } = open(async () => {
      left -= 1;
      if (left > 0) throw new CallError('offline');
      return { rev: 12 };
    });
    outbox.add('hello');
    await tick(20_000);
    expect(said).toHaveBeenCalledTimes(4);
    expect(new Set(said.mock.calls.map(([{ id }]) => id)).size).toBe(1);
    expect(new Set(said.mock.calls.map(([{ at }]) => at)).size).toBe(1);
    expect(words()[0]?.state).toBe('sent');
  });

  it('goes on after a reload with the words that were not sent', async () => {
    const before = open(() => Promise.reject(new CallError('offline')));
    before.outbox.add('hello');
    await tick(0);
    before.outbox.stop();
    const { said } = open(taken);
    await tick(0);
    expect(said).toHaveBeenCalledTimes(1);
    expect(said.mock.calls[0]?.[0].id).toBe(before.said.mock.calls[0]?.[0].id);
  });

  it('asks before it sends words older than ten minutes, and sends them as said now', async () => {
    const before = open(() => Promise.reject(new CallError('offline')));
    before.outbox.add('in an hour');
    await tick(0);
    before.outbox.stop();
    await tick(11 * MINUTE);
    const { outbox, said, words } = open(taken);
    await tick(MINUTE);
    expect(said).not.toHaveBeenCalled();
    expect(words()[0]).toMatchObject({ state: 'held', why: 'old' });
    outbox.sendNow(words()[0]!.id);
    await tick(0);
    expect(said).toHaveBeenCalledTimes(1);
    expect(said.mock.calls[0]?.[0].at).toBe(new Date().toISOString());
  });

  it('holds words that grow old while the page tries', async () => {
    const { outbox, words } = open(() => Promise.reject(new CallError('offline')));
    outbox.add('hello');
    await tick(11 * MINUTE);
    expect(words()[0]).toMatchObject({ state: 'held', why: 'old' });
  });

  it('throws words away when the person says so', async () => {
    const { outbox, words } = open(() => Promise.reject(new CallError('full')));
    outbox.add('hello');
    await tick(0);
    expect(words()[0]).toMatchObject({ state: 'held', why: 'full' });
    outbox.discard(words()[0]!.id);
    expect(words()).toEqual([]);
    expect(openKept('p1').read().words).toEqual([]);
  });

  it('does not let a refused message keep back the next one', async () => {
    const { outbox, said, words } = open(async ({ text }) => {
      if (text === 'bad') throw new CallError('invalid');
      return { rev: 12 };
    });
    outbox.add('bad');
    outbox.add('good');
    await tick(0);
    expect(said).toHaveBeenCalledTimes(2);
    expect(words().map(({ state }) => state)).toEqual(['held', 'sent']);
  });

  it('gives way to the conversation once the words stand there', async () => {
    const { outbox, words } = open(taken);
    outbox.add('one');
    outbox.add('two');
    await tick(0);
    outbox.arrived(11, new Set([words()[0]!.id]));
    expect(words().map(({ text }) => text)).toEqual(['two']);
    outbox.arrived(12, new Set());
    expect(words()).toEqual([]);
  });

  it('tries at once when the connection is back', async () => {
    let offline = true;
    const { outbox, said } = open(async () => {
      if (offline) throw new CallError('offline');
      return { rev: 12 };
    });
    outbox.add('hello');
    await tick(60_000);
    const before = said.mock.calls.length;
    offline = false;
    outbox.wake();
    await tick(0);
    expect(said).toHaveBeenCalledTimes(before + 1);
  });

  it('keeps the words when the session has ended', async () => {
    const { outbox, seen } = open(() => Promise.reject(new CallError('signed_out')));
    outbox.add('hello');
    await tick(MINUTE);
    expect(seen.out).toBe(1);
    expect(openKept('p1').read().words).toHaveLength(1);
  });
});
