import { describe, expect, it, vi } from 'vitest';
import { withActivityAdmission } from '../activity-api.js';
import { createUnitActivity } from '../unit-activity.js';
import type { TPersonalApi } from '../personal-api.js';

const request: Parameters<TPersonalApi>[0] = {
  method: 'POST',
  path: '/wiki/forget',
  segments: ['wiki', 'forget'],
  query: new URLSearchParams(),
  body: {},
};

describe('API activity admission', () => {
  it('holds admission until an in-flight mutation settles and refuses new calls while sealed', async () => {
    const activity = createUnitActivity();
    let complete!: (value: Awaited<ReturnType<TPersonalApi>>) => void;
    const underlying = vi.fn<TPersonalApi>(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const api = withActivityAdmission(underlying, activity);
    const pending = api(request);
    expect(activity.freezeIfIdle('op', () => undefined)).toEqual({ status: 'busy' });
    complete({ status: 200, body: { ok: true } });
    await pending;
    const frozen = activity.freezeIfIdle('op', () => undefined);
    expect(frozen.status).toBe('frozen');
    expect((await api(request)).status).toBe(503);
    expect(underlying).toHaveBeenCalledTimes(1);
    if (frozen.status !== 'frozen') throw new Error('expected frozen');
    activity.release('op', frozen.token);
    const resumed = api(request);
    complete({ status: 200, body: { ok: true } });
    expect((await resumed).status).toBe(200);
  });

  it('releases admission when the handler throws before returning a promise', () => {
    const activity = createUnitActivity();
    const api = withActivityAdmission(() => {
      throw new Error('failed');
    }, activity);
    expect(() => api(request)).toThrow('failed');
    expect(activity.freezeIfIdle('op', () => undefined).status).toBe('frozen');
  });
});
