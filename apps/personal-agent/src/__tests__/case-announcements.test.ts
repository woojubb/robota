import { describe, expect, it, vi } from 'vitest';

import { createCaseAnnouncements } from '../case-announcements.js';
import { createUnitActivity } from '../unit-activity.js';

describe('case announcements during maintenance', () => {
  it('holds activity until both independent side effects have settled', async () => {
    const activity = createUnitActivity();
    let finishReaction!: () => void;
    let finishDelivery!: () => void;
    const react = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishReaction = resolve;
        }),
    );
    const deliver = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishDelivery = resolve;
        }),
    );
    const notices = createCaseAnnouncements({ activity, react, deliver });
    const done = notices.announce('question');
    await Promise.resolve();
    expect(activity.freezeIfIdle('operation', () => undefined)).toEqual({ status: 'busy' });
    expect(() => notices.assertIdle()).toThrow(/pending/u);
    finishReaction();
    await Promise.resolve();
    expect(activity.freezeIfIdle('operation', () => undefined)).toEqual({ status: 'busy' });
    finishDelivery();
    await done;
    expect(activity.freezeIfIdle('operation', () => undefined).status).toBe('frozen');
    expect(() => notices.assertIdle()).not.toThrow();
  });

  it('retains a question received while sealed and retries it after release', async () => {
    vi.useFakeTimers();
    try {
      const activity = createUnitActivity();
      const frozen = activity.freezeIfIdle('operation', () => undefined);
      if (frozen.status !== 'frozen') throw new Error('expected a seal');
      const react = vi.fn(async () => undefined);
      const deliver = vi.fn(async () => undefined);
      const notices = createCaseAnnouncements({ activity, react, deliver });
      const done = notices.announce('question');
      await vi.advanceTimersByTimeAsync(750);
      expect(react).not.toHaveBeenCalled();
      expect(deliver).not.toHaveBeenCalled();
      expect(() => notices.assertIdle()).toThrow(/pending/u);
      expect(activity.release('operation', frozen.token)).toEqual({ status: 'released' });
      await vi.advanceTimersByTimeAsync(250);
      await done;
      expect(react).toHaveBeenCalledExactlyOnceWith('question');
      expect(deliver).toHaveBeenCalledExactlyOnceWith('question');
      expect(() => notices.assertIdle()).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});
