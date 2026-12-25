import { afterEach, describe, expect, it, vi } from 'vitest';

import { withinDeadline } from '../within-deadline.js';

const LIMIT = { defaultMs: 5_000, expired: 'The step took too long.' };
const never = new Promise<never>(() => undefined);

afterEach(() => {
  vi.useRealTimers();
});

describe('a wait for another process', () => {
  it('has the default of its step without a deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ended = vi.fn();
    const outcome = withinDeadline(never, LIMIT).catch((error: unknown) => {
      ended();
      return error;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toEqual(new Error('The step took too long.'));
  });

  it('has the deadline of its caller instead, however far away that is', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const deadline = new AbortController();
    const ended = vi.fn();
    const outcome = withinDeadline(never, { ...LIMIT, deadline: deadline.signal }).catch(
      (error: unknown) => {
        ended();
        return error;
      },
    );
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(ended).not.toHaveBeenCalled();
    deadline.abort();
    expect(await outcome).toEqual(new Error('The step took too long.'));
  });

  it.each([
    ['has passed', 0, 5_000],
    ['is about to pass', 1, 5_000],
    ['is further away than its default', 60_000, 60_000],
  ])('has at least its default when it cleans up and the deadline %s', async (_name, passesAt, endsAt) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const deadline = new AbortController();
    if (passesAt === 0) deadline.abort();
    else setTimeout(() => deadline.abort(), passesAt);
    const ended = vi.fn();
    const outcome = withinDeadline(never, { ...LIMIT, deadline: deadline.signal, cleanup: true }).catch(
      (error: unknown) => {
        ended();
        return error;
      },
    );
    await vi.advanceTimersByTimeAsync(endsAt - 1);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toHaveBeenCalledOnce();
    expect(await outcome).toEqual(new Error('The step took too long.'));
  });

  it('is over at once when the deadline has passed', async () => {
    await expect(
      withinDeadline(never, { ...LIMIT, deadline: AbortSignal.abort() }),
    ).rejects.toThrow('The step took too long.');
  });

  it.each([
    ['answer', async () => 'answered', { status: 'fulfilled', value: 'answered' }],
    [
      'refusal',
      async () => {
        throw new Error('refused');
      },
      { status: 'rejected' },
    ],
  ])('passes on the %s and leaves no timer behind', async (_name, action, outcome) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const [settled] = await Promise.allSettled([withinDeadline(action(), LIMIT)]);
    expect(settled).toMatchObject(outcome);
    expect(vi.getTimerCount()).toBe(0);
  });
});
