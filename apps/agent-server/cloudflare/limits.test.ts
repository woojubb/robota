import type { IAdmissionInput } from '@robota-sdk/agent-platform';
import { describe, expect, it } from 'vitest';

import { count, hostedAdmission, networkOf } from './limits.js';

const LIMITS = {
  activeRuns: 16,
  memberActiveRuns: 10,
  memberDailyUnits: 200_000,
  accountDailyUnits: 40_000,
};

function input(state: { owner?: string; active?: number; all?: number; own?: number }) {
  return {
    project: {
      id: 'p_1',
      name: 'one',
      status: 'active',
      createdAt: '2026-12-19T00:00:00.000Z',
      limits: { maxConcurrentRuns: 100, dailyUnitLimit: 1_000_000 },
      ...(state.owner ? { ownerId: state.owner } : {}),
    },
    capability: 'agent.run@1',
    now: '2026-12-19T01:00:00.000Z',
    records: {
      countActiveRuns: async () => 0,
      countAllActiveRuns: async () => state.active ?? 0,
      sumOwnedDay: async () => state.all ?? 0,
      getDay: async (key: string) => ({ units: key === 'p_1' ? 0 : (state.own ?? 0), runs: 0 }),
      listDay: async () => ({}),
    },
  } as unknown as IAdmissionInput;
}

describe('hosted admission', () => {
  const policy = hostedAdmission(LIMITS);

  it('keeps executors free for operator projects when members fill theirs', async () => {
    expect(await policy.check(input({ owner: 'a_1', active: 9 }))).toBeUndefined();
    expect(await policy.check(input({ owner: 'a_1', active: 10 }))).toBeTypeOf('string');
    expect(await policy.check(input({ active: 15 }))).toBeUndefined();
    expect(await policy.check(input({ active: 16 }))).toBeTypeOf('string');
  });

  it('bounds a day of each member and of all members, and no operator project', async () => {
    expect(await policy.check(input({ owner: 'a_1', own: 40_000 }))).toContain('Your account');
    expect(await policy.check(input({ owner: 'a_1', all: 200_000 }))).toContain('shared');
    expect(await policy.check(input({ own: 40_000, all: 200_000 }))).toBeUndefined();
  });

  it('admits nothing while the server is quiesced', async () => {
    const quiesced = hostedAdmission({ ...LIMITS, activeRuns: 0 });
    expect(await quiesced.check(input({ owner: 'a_1' }))).toBeTypeOf('string');
    expect(await quiesced.check(input({}))).toBeTypeOf('string');
  });
});

describe('a count from a variable', () => {
  it('takes the default when unset or empty, and refuses what is not a whole number', () => {
    expect(count('X', undefined, 7)).toBe(7);
    expect(count('X', ' ', 7)).toBe(7);
    expect(count('X', '0', 7)).toBe(0);
    expect(() => count('X', '1e9', 7)).toThrow('X must be a whole number');
    expect(() => count('X', '-1', 7)).toThrow('X');
  });
});

describe('the network an attempt is counted by', () => {
  it('is the address itself for IPv4 and the /64 for IPv6', () => {
    expect(networkOf('203.0.113.9')).toBe('203.0.113.9');
    expect(networkOf('::ffff:203.0.113.9')).toBe('203.0.113.9');
    const one = networkOf('2001:db8:0:12::1');
    expect(networkOf('2001:0db8:0000:0012:ffff:1:2:3')).toBe(one);
    expect(networkOf('2001:db8:0:13::1')).not.toBe(one);
    expect(networkOf('2001:db8::1')).toBe('2001:db8:0:0::/64');
  });
});
