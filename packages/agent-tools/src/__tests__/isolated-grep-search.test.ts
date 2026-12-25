import { Worker } from 'node:worker_threads';

import { afterEach, expect, it, vi } from 'vitest';

import { IsolatedGrepSearch } from '../builtins/isolated-grep-search.js';
import { NO_DEADLINE } from './grep-timers.js';

import type { IGrepTimers } from '../builtins/isolated-grep-search.js';

/** Backtracks for years on the line below, so only the end of its worker ends the match. */
const RUNAWAY_PATTERN = '^(a+)+$';
const RUNAWAY_LINE = `${'a'.repeat(60)}!`;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('rejects aggregate output before returning a later large match', async () => {
  const search = new IsolatedGrepSearch('x', undefined, { timers: NO_DEADLINE });
  try {
    const content = 'x'.repeat(1_100_000);
    for (let index = 0; index < 3; index++) {
      const matches = await search.search(content, `match-${index}.txt`, 0, 'content');
      expect(matches).toHaveLength(1);
    }
    const outcome = await search.search(content, 'match-4.txt', 0, 'content').then(
      () => 'unexpected success',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    expect(outcome).toBe('Grep search exceeded its byte limit');
  } finally {
    await search.stop();
  }
});

it('ends the worker of a search whose deadline passes, and only then reports the timeout', async () => {
  const setTimer = vi.fn<IGrepTimers['setTimer']>(() => ({ clear: () => undefined }));
  const terminate = vi.spyOn(Worker.prototype, 'terminate');
  const search = new IsolatedGrepSearch(RUNAWAY_PATTERN, undefined, { timers: { setTimer } });
  try {
    const order: string[] = [];
    const reported = search.search(RUNAWAY_LINE, 'runaway.txt', 0, 'count').then(
      () => 'unexpected success',
      (error: unknown) => {
        order.push('timeout reported');
        return error instanceof Error ? error.message : String(error);
      },
    );
    expect(setTimer).toHaveBeenCalledOnce();
    const [passDeadline] = setTimer.mock.calls[0]!;
    passDeadline();
    expect(terminate).toHaveBeenCalledOnce();
    const worker = terminate.mock.contexts[0] as Worker;
    worker.once('exit', () => order.push('worker ended'));

    expect(await reported).toBe('Grep search timed out');
    expect(order).toEqual(['worker ended', 'timeout reported']);
  } finally {
    await search.stop();
  }
});

it('gives a search two seconds when its caller sets no deadline', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const terminate = vi.spyOn(Worker.prototype, 'terminate');
  const search = new IsolatedGrepSearch('x');
  try {
    vi.advanceTimersByTime(1_999);
    expect(terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(terminate).toHaveBeenCalledOnce();
  } finally {
    await search.stop();
  }
});

it('tells whoever comes too late why the search is over', async () => {
  const search = new IsolatedGrepSearch('x', undefined, { timers: NO_DEADLINE });
  const stopped = search.stop(new Error('Grep search worker failed'));
  expect(search.over.reason).toMatchObject({ message: 'Grep search worker failed' });
  await expect(search.search('x', 'late.txt', 0, 'count')).rejects.toThrow(
    'Grep search worker failed',
  );
  await stopped;
});
