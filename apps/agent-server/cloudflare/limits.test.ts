import { readFileSync } from 'node:fs';

import type { IAdmissionInput } from '@robota-sdk/agent-platform';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { hostedDirectory } from '../src/hosted.js';
import rates from '../src/supply-rates.json' with { type: 'json' };
import { EXECUTORS } from './executor-pool.js';
import {
  deploymentCapacity,
  supplyAssignment,
  count,
  hostedAdmission,
  hostedLimits,
  memberCeilings,
  networkOf,
} from './limits.js';

const LIMITS = {
  activeRuns: 16,
  memberActiveRuns: 10,
  memberDailyUnits: 2_000_000,
  accountDailyUnits: 1_000_000,
  memberDailyRuns: 500,
  accountDailyRuns: 100,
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
      limits: { maxConcurrentRuns: 100, dailyUnitLimit: 5_000_000 },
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

  it('assigns capacity only to the reviewed account and its named projects', () => {
    const assign = supplyAssignment({
      ownerId: 'owner',
      projects: { one: 'standard', two: 'peak' },
    });
    expect(assign('owner', 'one')).toBe('standard');
    expect(assign('owner', 'two')).toBe('peak');
    expect(assign('other', 'two')).toBeUndefined();
    expect(assign('owner', 'unassigned')).toBeUndefined();
    expect(assign('owner', 'toString')).toBeUndefined();
    expect(supplyAssignment()('owner', 'two')).toBeUndefined();
  });

  it('keeps executors free for operator projects when members fill theirs', async () => {
    expect(await policy.check(input({ owner: 'a_1', active: 9 }))).toBeUndefined();
    expect(await policy.check(input({ owner: 'a_1', active: 10 }))).toEqual(full);
    expect(await policy.check(input({ active: 15 }))).toBeUndefined();
    expect(await policy.check(input({ active: 16 }))).toEqual(full);
  });

  it('bounds a day of each member and of all members, and no operator project', async () => {
    expect(await policy.check(input({ owner: 'a_1', own: 999_999 }))).toBeUndefined();
    expect(await policy.check(input({ owner: 'a_1', own: 1_000_000 }))).toEqual({
      reason: 'account-units',
      message: expect.stringContaining('Your account'),
      resetsAt,
    });
    expect(await policy.check(input({ owner: 'a_1', all: 2_000_000 }))).toEqual({
      reason: 'shared-units',
      message: expect.stringContaining('shared'),
      resetsAt,
    });
    expect(await policy.check(input({ own: 1_000_000, all: 2_000_000 }))).toBeUndefined();
  });

  it('bounds the runs each member and all members start in a day, and no operator project', async () => {
    expect(await policy.check(input({ owner: 'a_1', ownRuns: 99, allRuns: 499 }))).toBeUndefined();
    expect(await policy.check(input({ owner: 'a_1', ownRuns: 100 }))).toEqual({
      reason: 'account-runs',
      message: expect.stringContaining('Your account started the 100 runs'),
      resetsAt,
    });
    expect(await policy.check(input({ owner: 'a_1', allRuns: 500 }))).toEqual({
      reason: 'shared-runs',
      message: expect.stringContaining('shared'),
      resetsAt,
    });
    expect(await policy.check(input({ ownRuns: 100, allRuns: 500 }))).toBeUndefined();
    const answer = input({ owner: 'a_1', ownRuns: 100, allRuns: 500, answer: true });
    expect(await policy.check(answer)).toBeUndefined();
  });

  it('leaves a run of a member the least of its limits, and one of an operator its project', async () => {
    expect(await policy.allowance(input({ owner: 'a_1', own: 999_999 }))).toBe(1);
    expect(await policy.allowance(input({ owner: 'a_1', all: 1_995_000 }))).toBe(5_000);
    expect(await policy.allowance(input({ own: 399_999, all: 1_995_000 }))).toBe(5_000_000);
  });

  it('reads its limits from variables, and keeps every bound when they are unset', () => {
    expect(hostedLimits({})).toEqual(LIMITS);
    const set = hostedLimits({ ACCOUNT_DAILY_RUNS: '5', MEMBER_DAILY_RUNS: '40' });
    expect(set).toEqual({ ...LIMITS, accountDailyRuns: 5, memberDailyRuns: 40 });
    expect(() => hostedLimits({ ACCOUNT_DAILY_RUNS: 'many' })).toThrow('ACCOUNT_DAILY_RUNS');
  });

  it('tells members the ceilings it keeps on them', () => {
    expect(memberCeilings(LIMITS)).toEqual({
      account: { units: 1_000_000, runs: 100 },
      shared: { units: 2_000_000, runs: 500 },
    });
  });

  it('leaves the store most of its room for the projects of the operator', () => {
    const { memberDailyRuns, memberDailyUnits } = hostedLimits({});
    // What a run can leave whatever it used: the largest result the kit stores.
    const result = 256 * 1024;
    // What it leaves because it worked: words the model read or wrote, about four bytes for a token. An
    // agent run keeps them up to three times (its steps, its conversation, its answer), a turn once, and
    // each of the two has a day of its own.
    const bytesPerUnit = 4 * 3 + 4;
    const kept =
      rates.limits.retentionDays * (memberDailyRuns * result + memberDailyUnits * bytesPerUnit);
    expect(kept).toBeLessThan(10e9 / 2);
  });

  it('lets one project use all that its account may', () => {
    expect(hostedDirectory.memberLimits.dailyUnitLimit).toBe(hostedLimits({}).accountDailyUnits);
  });

  it('is configured with the same amounts in every environment', () => {
    const file = new URL('../wrangler.jsonc', import.meta.url);
    const { config } = ts.parseConfigFileTextToJson(file.pathname, readFileSync(file, 'utf8'));
    for (const { vars, containers } of [config, config.env.staging]) {
      expect(hostedLimits(vars)).toEqual(LIMITS);
      expect(vars.RESERVED_CAPACITY).toEqual({});
      expect(containers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            class_name: 'Executor',
            instance_type: 'basic',
            max_instances: EXECUTORS.length,
          }),
          expect.objectContaining({
            class_name: 'BrowserRenderer',
            instance_type: { vcpu: 1, memory_mib: 3072, disk_mb: 4000 },
            max_instances: 1,
          }),
        ]),
      );
    }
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

describe('private project capacity', () => {
  const ownerId = 'a_' + 'a'.repeat(16);
  const projectId = 'p_' + 'b'.repeat(16);
  const grant = { ownerId, projectId, tier: 'peak', monthlyUsdCents: 65000 };
  const config = { SPONSORED_CAPACITY: JSON.stringify(grant) };

  it('pairs the grant and support limit only for the same directory identity', () => {
    const { assignment, sponsoredMonthlyUsdCents } = deploymentCapacity(config);
    expect(assignment(ownerId, projectId)).toBe('peak');
    expect(sponsoredMonthlyUsdCents(ownerId, projectId)).toBe(65000);
    expect(memberCeilings(LIMITS, assignment).reserved?.(ownerId, projectId)?.project).toEqual({
      concurrent: 6,
      runs: 2000,
      units: 20_000_000,
    });
    for (const [id, project] of [
      ['other', projectId],
      [ownerId, 'other'],
    ]) {
      expect(assignment(id, project)).toBeUndefined();
      expect(sponsoredMonthlyUsdCents(id, project)).toBeUndefined();
    }
    const ordinary = deploymentCapacity({
      RESERVED_CAPACITY: { ownerId, projects: { [projectId]: 'standard' } },
    });
    expect(ordinary.assignment(ownerId, projectId)).toBe('standard');
    expect(ordinary.sponsoredMonthlyUsdCents(ownerId, projectId)).toBeUndefined();
  });

  it('refuses ambiguous grants or invalid identities and limits without disclosing them', () => {
    for (const change of [
      { tier: 'custom' },
      { ownerId: '' },
      { projectId: 'p_bad' },
      { extra: true },
      { monthlyUsdCents: 0 },
      { monthlyUsdCents: 0.1 },
      { monthlyUsdCents: '100' },
      { monthlyUsdCents: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      const value = JSON.stringify({ ...grant, ...change });
      const invalid = deploymentCapacity({ SPONSORED_CAPACITY: value });
      expect(invalid.assignment(ownerId, projectId)).toBeUndefined();
      expect(invalid.sponsoredMonthlyUsdCents(ownerId, projectId)).toBeUndefined();
    }
    for (const env of [
      {},
      { SPONSORED_CAPACITY: '{' },
      { SPONSORED_CAPACITY: 'null' },
      { ...config, RESERVED_CAPACITY: { ownerId, projects: { [projectId]: 'peak' as const } } },
    ]) {
      const result = deploymentCapacity(env);
      expect(result.assignment(ownerId, projectId)).toBeUndefined();
      expect(result.sponsoredMonthlyUsdCents(ownerId, projectId)).toBeUndefined();
    }
  });
});
