import type { IAdmissionInput } from '@robota-sdk/agent-platform';
import { describe, expect, it } from 'vitest';

import { count, hostedAdmission, hostedLimits, memberCeilings, networkOf } from './limits.js';

const LIMITS = {
  activeRuns: 16,
  memberActiveRuns: 10,
  memberDailyUnits: 200_000,
  accountDailyUnits: 40_000,
  memberDailyRuns: 250,
  accountDailyRuns: 50,
};

function input(state: {
  owner?: string;
  active?: number;
  /** Units settled and runs started today, by every member and by this one. */
  all?: number;
  own?: number;
  allRuns?: number;
  ownRuns?: number;
  answer?: boolean;
}) {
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
    ...(state.owner ? { accountKey: `account:${state.owner}` } : {}),
    newRun: state.answer !== true,
    now: '2026-12-19T01:00:00.000Z',
    records: {
      countActiveRuns: async () => 0,
      countAllActiveRuns: async () => state.active ?? 0,
      sumOwnedDay: async () => state.all ?? 0,
      countOwnedRuns: async () => state.allRuns ?? 0,
      getDay: async (key: string) => ({ units: key === 'p_1' ? 0 : (state.own ?? 0), runs: 0 }),
      listDay: async () => ({ 'mcp.tools@1': { units: 0, runs: state.ownRuns ?? 0 } }),
    },
  } as unknown as IAdmissionInput;
}

describe('hosted admission', () => {
  const policy = hostedAdmission(LIMITS);
  /** When the day of `input` is over. */
  const resetsAt = '2026-12-20T00:00:00.000Z';
  /** Room comes back as runs end, so no time is told. */
  const full = {
    reason: 'deployment-runs',
    message: 'The platform is running as many runs as it can; retry shortly',
  };

  it('keeps executors free for operator projects when members fill theirs', async () => {
    expect(await policy.check(input({ owner: 'a_1', active: 9 }))).toBeUndefined();
    expect(await policy.check(input({ owner: 'a_1', active: 10 }))).toEqual(full);
    expect(await policy.check(input({ active: 15 }))).toBeUndefined();
    expect(await policy.check(input({ active: 16 }))).toEqual(full);
  });

  it('bounds a day of each member and of all members, and no operator project', async () => {
    expect(await policy.check(input({ owner: 'a_1', own: 40_000 }))).toEqual({
      reason: 'account-units',
      message: expect.stringContaining('Your account'),
      resetsAt,
    });
    expect(await policy.check(input({ owner: 'a_1', all: 200_000 }))).toEqual({
      reason: 'shared-units',
      message: expect.stringContaining('shared'),
      resetsAt,
    });
    expect(await policy.check(input({ own: 40_000, all: 200_000 }))).toBeUndefined();
  });

  it('bounds the runs each member and all members start in a day, and no operator project', async () => {
    expect(await policy.check(input({ owner: 'a_1', ownRuns: 49, allRuns: 249 }))).toBeUndefined();
    expect(await policy.check(input({ owner: 'a_1', ownRuns: 50 }))).toEqual({
      reason: 'account-runs',
      message: expect.stringContaining('Your account started the 50 runs'),
      resetsAt,
    });
    expect(await policy.check(input({ owner: 'a_1', allRuns: 250 }))).toEqual({
      reason: 'shared-runs',
      message: expect.stringContaining('shared'),
      resetsAt,
    });
    expect(await policy.check(input({ ownRuns: 50, allRuns: 250 }))).toBeUndefined();
    const answer = input({ owner: 'a_1', ownRuns: 50, allRuns: 250, answer: true });
    expect(await policy.check(answer)).toBeUndefined();
  });

  it('leaves a run of a member the least of its limits, and one of an operator its project', async () => {
    expect(await policy.allowance(input({ owner: 'a_1', own: 30_000 }))).toBe(10_000);
    expect(await policy.allowance(input({ owner: 'a_1', all: 195_000 }))).toBe(5_000);
    expect(await policy.allowance(input({ own: 30_000, all: 195_000 }))).toBe(1_000_000);
  });

  it('reads its limits from variables, and keeps every bound when they are unset', () => {
    expect(hostedLimits({})).toEqual(LIMITS);
    const set = hostedLimits({ ACCOUNT_DAILY_RUNS: '5', MEMBER_DAILY_RUNS: '40' });
    expect(set).toEqual({ ...LIMITS, accountDailyRuns: 5, memberDailyRuns: 40 });
    expect(() => hostedLimits({ ACCOUNT_DAILY_RUNS: 'many' })).toThrow('ACCOUNT_DAILY_RUNS');
  });

  it('tells members the ceilings it keeps on them', () => {
    expect(memberCeilings(LIMITS)).toEqual({
      account: { units: 40_000, runs: 50 },
      shared: { units: 200_000, runs: 250 },
    });
  });

  it('leaves the store most of its room for the projects of the operator', () => {
    const { memberDailyRuns, memberDailyUnits } = hostedLimits({});
    // What a run can leave whatever it used: the largest result the kit stores.
    const result = 256 * 1024;
    // What it can leave because it worked: a step keeps at most 8 KiB of what a tool returned, and the
    // call before it took the model at least 30 tokens to write.
    const bytesPerUnit = (8 * 1024) / 30;
    const kept = 30 * (memberDailyRuns * result + memberDailyUnits * bytesPerUnit);
    expect(kept).toBeLessThan(10e9 / 2);
  });

  it('admits nothing while the server is quiesced', async () => {
    const quiesced = hostedAdmission({ ...LIMITS, activeRuns: 0 });
    expect(await quiesced.check(input({ owner: 'a_1' }))).toEqual(full);
    expect(await quiesced.check(input({}))).toEqual(full);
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
