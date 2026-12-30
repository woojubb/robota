import {
  deploymentRunCap,
  memberDailyCap,
  memberRunCap,
  withReservedCapacity,
  type TReservation,
  type IAdmissionInput,
  type IAdmissionPolicy,
  type IMemberCeilings,
} from '@robota-sdk/agent-platform';

import rates from '../src/supply-rates.json' with { type: 'json' };

/** A reviewed, host-side allocation. No account is assigned by default. */
export type TSupplyAssignment = (
  ownerId: string,
  projectId: string,
) => 'standard' | 'peak' | undefined;

/** The reserved pool fits one account. No assignment is inherited by a new owner or project. */
export function supplyAssignment(config?: ILimitVariables['RESERVED_CAPACITY']): TSupplyAssignment {
  const projects = new Map(Object.entries(config?.projects ?? {}));
  return (ownerId, projectId) =>
    ownerId === config?.ownerId ? projects.get(projectId) : undefined;
}

interface IGrant {
  ownerId: string;
  projectId: string;
  tier: 'standard' | 'peak';
  monthlyUsdCents: number;
}

function isGrant(value: unknown): value is IGrant {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 4) return false;
  const grant = value as Partial<IGrant>;
  return (
    typeof grant.ownerId === 'string' &&
    /^a_[a-z0-9]{16}$/u.test(grant.ownerId) &&
    typeof grant.projectId === 'string' &&
    /^p_[a-z0-9]{16}$/u.test(grant.projectId) &&
    (grant.tier === 'standard' || grant.tier === 'peak') &&
    typeof grant.monthlyUsdCents === 'number' &&
    Number.isSafeInteger(grant.monthlyUsdCents) &&
    grant.monthlyUsdCents > 0
  );
}

/** A single private grant selects both the reserved pool and the sponsor. Only one account fits. */
export function deploymentCapacity({
  RESERVED_CAPACITY: existing,
  SPONSORED_CAPACITY: raw,
}: ILimitVariables) {
  let assignment = supplyAssignment(existing);
  let limit: number | undefined;
  if (raw !== undefined) {
    let grant: unknown;
    try {
      grant = JSON.parse(raw);
    } catch {
      // Never log the parser's exception. It may contain private binding data.
    }
    if (isGrant(grant) && !Object.keys(existing ?? {}).length) {
      assignment = supplyAssignment({
        ownerId: grant.ownerId,
        projects: { [grant.projectId]: grant.tier },
      });
      limit = grant.monthlyUsdCents;
    } else {
      console.error('Invalid or conflicting reserved capacity assignment');
      assignment = supplyAssignment();
    }
  }
  return {
    assignment,
    sponsoredMonthlyUsdCents: (ownerId: string, projectId: string) =>
      assignment(ownerId, projectId) ? limit : undefined,
  };
}

const { account, project } = rates.limits.prepaidTarget;
function reservation(assignment: TSupplyAssignment): TReservation {
  return (ownerId, projectId) => {
    const grant = assignment(ownerId, projectId);
    if (grant === 'standard') return { project, account };
    if (grant === 'peak')
      return { project: { ...project, concurrent: account.concurrent }, account };
    return undefined;
  };
}

/** A count from a variable; unset or empty takes the default, so leaving one out never lifts a bound. */
export function count(name: string, value: string | undefined, fallback: number): number {
  const text = value?.trim();
  if (!text) return fallback;
  if (!/^\d+$/.test(text)) throw new Error(`${name} must be a whole number`);
  return Number(text);
}

/** The Worker's variables that set its limits; each has a default. */
export interface ILimitVariables {
  /** Private deployment binding. Never forward it to an executor or a public route. */
  SPONSORED_CAPACITY?: string;
  /** Empty until a reviewed allocation. No public endpoint can write to this map. */
  RESERVED_CAPACITY?: { ownerId?: string; projects?: Record<string, 'standard' | 'peak'> };
  /** Queued or running work per executor pool. Zero quiesces both pools. */
  MAX_ACTIVE_RUNS?: string;
  /** A member's run is admitted while fewer than this many runs work, so some stay free for operators. */
  MEMBER_ACTIVE_RUNS?: string;
  /** Units members together, and one member, may settle in a UTC day, for each capability. */
  MEMBER_DAILY_UNITS?: string;
  ACCOUNT_DAILY_UNITS?: string;
  /** Runs members together, and one member, may start in a UTC day, whatever the runs use. */
  MEMBER_DAILY_RUNS?: string;
  ACCOUNT_DAILY_RUNS?: string;
}

export interface IHostedLimits {
  /** Active run cap for each pool. Reserved work also has a lower account cap. */
  activeRuns: number;
  /** Of those, how many may be working when a member's run is still admitted. */
  memberActiveRuns: number;
  /** Units all members together, and one of them, may settle in a UTC day, per capability. */
  memberDailyUnits: number;
  accountDailyUnits: number;
  /** Runs all members together, and one of them, may start in a UTC day, over every capability. */
  memberDailyRuns: number;
  accountDailyRuns: number;
}

/**
 * The limits a deployment's variables set, read once for what refuses a run and for what tells people of
 * it. A finished run stays in the one store for its retention, so the default number of members' runs is
 * the one that leaves more than half of the store to the operator's projects even when every day is used
 * up: each run counts as the largest result there is, and each unit as the words the model read or wrote
 * for it. It is a bound for ordinary use; the hourly size in the log shows what is really kept.
 */
export function hostedLimits(env: ILimitVariables): IHostedLimits {
  const { sharedPool, account } = rates.limits.free;
  return {
    activeRuns: count('MAX_ACTIVE_RUNS', env.MAX_ACTIVE_RUNS, 16),
    memberActiveRuns: count(
      'MEMBER_ACTIVE_RUNS',
      env.MEMBER_ACTIVE_RUNS,
      sharedPool.memberAdmissionBelow,
    ),
    memberDailyUnits: count('MEMBER_DAILY_UNITS', env.MEMBER_DAILY_UNITS, sharedPool.units),
    accountDailyUnits: count('ACCOUNT_DAILY_UNITS', env.ACCOUNT_DAILY_UNITS, account.units),
    memberDailyRuns: count('MEMBER_DAILY_RUNS', env.MEMBER_DAILY_RUNS, sharedPool.runs),
    accountDailyRuns: count('ACCOUNT_DAILY_RUNS', env.ACCOUNT_DAILY_RUNS, account.runs),
  };
}

/** What the admission below keeps on members, for the usage their projects are shown. */
export function memberCeilings(
  limits: IHostedLimits,
  assignment?: TSupplyAssignment,
): IMemberCeilings {
  return {
    ...(assignment ? { reserved: reservation(assignment) } : {}),
    account: { units: limits.accountDailyUnits, runs: limits.accountDailyRuns },
    shared: { units: limits.memberDailyUnits, runs: limits.memberDailyRuns },
  };
}

/**
 * The original pool serves all unassigned projects. Anyone may sign up, so members' runs stop being
 * admitted while some executor capacity is still free for the projects an operator made, and a day of
 * what members use and of the runs they start has ceilings those projects do not share.
 */
export function hostedAdmission(
  limits: IHostedLimits,
  assignment?: TSupplyAssignment,
  storedBytes?: () => number,
): IAdmissionPolicy {
  const operators = deploymentRunCap(limits.activeRuns);
  const members = memberRunCap(limits.memberDailyRuns, {
    perAccount: limits.accountDailyRuns,
    policy: memberDailyCap(limits.memberDailyUnits, {
      perAccount: limits.accountDailyUnits,
      policy: deploymentRunCap(Math.min(limits.activeRuns, limits.memberActiveRuns)),
    }),
  });
  const policyOf = ({ project }: IAdmissionInput) =>
    project.ownerId === undefined ? operators : members;
  const shared: IAdmissionPolicy = {
    check: (input) => policyOf(input).check(input),
    allowance: (input) => policyOf(input).allowance(input),
  };
  // Even while no account is assigned, keep a previously reserved run out of the shared pool.
  const policy = withReservedCapacity(shared, {
    maxActiveRuns: Math.min(limits.activeRuns, account.concurrent),
    select: reservation(assignment ?? (() => undefined)),
  });
  return {
    ...policy,
    async check(input) {
      // Keep 6 GB of the 10 GB SQLite object for existing work, including the 4.9 GB
      // ordinary-use estimate for members. Existing runs can still answer and finish.
      if (input.reserved && input.newRun && storedBytes && storedBytes() >= 4_000_000_000)
        return { reason: 'storage-pressure', message: 'Reserved storage is at capacity' };
      return policy.check(input);
    },
  };
}

/**
 * What to count attempts by: an IPv4 address, or the /64 an IPv6 address is in, because one connection
 * usually holds all of it and could otherwise take a fresh allowance with every address.
 */
export function networkOf(address: string): string {
  if (!address.includes(':')) return address;
  const embedded = /:(\d+\.\d+\.\d+\.\d+)$/.exec(address)?.[1];
  if (embedded) return embedded;
  const [head = '', tail] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups =
    tail === undefined
      ? left
      : [
          ...left,
          ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'),
          ...right,
        ];
  return `${groups
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(':')}::/64`;
}
