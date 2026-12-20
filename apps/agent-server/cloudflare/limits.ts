import {
  deploymentRunCap,
  memberDailyCap,
  memberRunCap,
  type IAdmissionInput,
  type IAdmissionPolicy,
  type IMemberCeilings,
} from '@robota-sdk/agent-platform';

/** A count from a variable; unset or empty takes the default, so leaving one out never lifts a bound. */
export function count(name: string, value: string | undefined, fallback: number): number {
  const text = value?.trim();
  if (!text) return fallback;
  if (!/^\d+$/.test(text)) throw new Error(`${name} must be a whole number`);
  return Number(text);
}

/** The Worker's variables that set its limits; each has a default. */
export interface ILimitVariables {
  /** Runs queued or running at once across every project. */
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
  /** Runs working at once, over every project. */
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
  return {
    activeRuns: count('MAX_ACTIVE_RUNS', env.MAX_ACTIVE_RUNS, 16),
    memberActiveRuns: count('MEMBER_ACTIVE_RUNS', env.MEMBER_ACTIVE_RUNS, 10),
    memberDailyUnits: count('MEMBER_DAILY_UNITS', env.MEMBER_DAILY_UNITS, 2_000_000),
    accountDailyUnits: count('ACCOUNT_DAILY_UNITS', env.ACCOUNT_DAILY_UNITS, 1_000_000),
    memberDailyRuns: count('MEMBER_DAILY_RUNS', env.MEMBER_DAILY_RUNS, 500),
    accountDailyRuns: count('ACCOUNT_DAILY_RUNS', env.ACCOUNT_DAILY_RUNS, 100),
  };
}

/** What the admission below keeps on members, for the usage their projects are shown. */
export function memberCeilings(limits: IHostedLimits): IMemberCeilings {
  return {
    account: { units: limits.accountDailyUnits, runs: limits.accountDailyRuns },
    shared: { units: limits.memberDailyUnits, runs: limits.memberDailyRuns },
  };
}

/**
 * The executors and one model budget serve every tenant. Anyone may sign up, so members' runs stop being
 * admitted while some executor capacity is still free for the projects an operator made, and a day of
 * what members use and of the runs they start has ceilings those projects do not share.
 */
export function hostedAdmission(limits: IHostedLimits): IAdmissionPolicy {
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
  return {
    check: (input) => policyOf(input).check(input),
    allowance: (input) => policyOf(input).allowance(input),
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
