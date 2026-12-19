import { describe, expect, it } from 'vitest';

import { checkAdmission } from '../domain/limits.js';
import type { IRun } from '../domain/records.js';
import { claim, heartbeat, interrupt, requestCancel, settle } from '../domain/run.js';

const T0 = '2026-12-06T10:00:00.000Z';
const T1 = '2026-12-06T10:00:30.000Z';
const T2 = '2026-12-06T10:05:00.000Z';
const queued: IRun = {
  id: 'run-aaaaaaaa',
  projectId: 'p_x',
  capability: 'c@1',
  status: 'queued',
  request: {},
  requestDigest: 'd',
  createdAt: T0,
  queuedAt: T0,
};
const usage = { units: 7, detail: {}, status: 'reported' as const };

describe('run lifecycle', () => {
  it('claims only a queued run, once', () => {
    const running = claim(queued, 'a', T0, 45_000);
    expect(running?.status).toBe('running');
    expect(running?.lease).toEqual({ owner: 'a', expiresAt: '2026-12-06T10:00:45.000Z' });
    expect(claim(running!, 'b', T0, 45_000)).toBeUndefined();
  });

  it('extends the lease only for its owner', () => {
    const running = claim(queued, 'a', T0, 45_000)!;
    expect(heartbeat(running, 'a', T1, 45_000)?.lease?.expiresAt).toBe('2026-12-06T10:01:15.000Z');
    expect(heartbeat(running, 'b', T1, 45_000)).toBeUndefined();
    expect(heartbeat(queued, 'a', T1, 45_000)).toBeUndefined();
  });

  it('settles for the owner and drops the lease', () => {
    const running = claim(queued, 'a', T0, 45_000)!;
    expect(settle(running, 'b', { status: 'succeeded' }, T1)).toBeUndefined();
    const done = settle(running, 'a', { status: 'succeeded', result: 'r', usage }, T1)!;
    expect(done).toMatchObject({ status: 'succeeded', result: 'r', finishedAt: T1 });
    expect(done.lease).toBeUndefined();
    expect(settle(done, 'a', { status: 'failed' }, T2)).toBeUndefined();
  });

  it('cancels a queued run at once and a running run at its next settlement', () => {
    expect(requestCancel(queued, T0).status).toBe('cancelled');
    const asked = requestCancel(claim(queued, 'a', T0, 45_000)!, T1);
    expect(asked).toMatchObject({ status: 'running', cancelRequested: true });
    const done = settle(asked, 'a', { status: 'succeeded', result: 'late', usage }, T2)!;
    expect(done.status).toBe('cancelled');
    expect(done.result).toBeUndefined();
    expect(done.usage?.units).toBe(7);
  });

  it('interrupts a run only after its lease expired, and never restarts it', () => {
    const running = claim(queued, 'a', T0, 45_000)!;
    expect(interrupt(running, T1)).toBeUndefined();
    const failed = interrupt(running, T2)!;
    expect(failed).toMatchObject({ status: 'failed', error: { code: 'interrupted' } });
    expect(failed.usage?.status).toBe('unknown');
    expect(claim(failed, 'b', T2, 45_000)).toBeUndefined();
  });
});

describe('admission limits', () => {
  const limits = { maxConcurrentRuns: 2, dailyUnitLimit: 100 };
  it('names the limit that refuses', () => {
    expect(checkAdmission({ activeRuns: 1, unitsToday: 99, limits })).toBeUndefined();
    expect(checkAdmission({ activeRuns: 2, unitsToday: 0, limits })).toBe('project-runs');
    expect(checkAdmission({ activeRuns: 0, unitsToday: 100, limits })).toBe('project-units');
  });
});
