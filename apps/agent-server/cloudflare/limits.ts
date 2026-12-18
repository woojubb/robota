import {
  deploymentRunCap,
  memberDailyCap,
  type IAdmissionPolicy,
} from '@robota-sdk/agent-platform';

/** A count from a variable; unset or empty takes the default, so leaving one out never lifts a bound. */
export function count(name: string, value: string | undefined, fallback: number): number {
  const text = value?.trim();
  if (!text) return fallback;
  if (!/^\d+$/.test(text)) throw new Error(`${name} must be a whole number`);
  return Number(text);
}

export interface IHostedLimits {
  /** Runs working at once, over every project. */
  activeRuns: number;
  /** Of those, how many may be working when a member's run is still admitted. */
  memberActiveRuns: number;
  /** Units all members together, and one of them, may settle in a UTC day, per capability. */
  memberDailyUnits: number;
  accountDailyUnits: number;
}

/**
 * The executors and one model budget serve every tenant. Anyone may sign up, so members' runs stop being
 * admitted while some executor capacity is still free for the projects an operator made, and a day of
 * what members use has a ceiling those projects do not share.
 */
export function hostedAdmission(limits: IHostedLimits): IAdmissionPolicy {
  const operators = deploymentRunCap(limits.activeRuns);
  const members = memberDailyCap(limits.memberDailyUnits, {
    perAccount: limits.accountDailyUnits,
    policy: deploymentRunCap(Math.min(limits.activeRuns, limits.memberActiveRuns)),
  });
  return {
    check: (input) => (input.project.ownerId === undefined ? operators : members).check(input),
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
