import type { TLimitReason } from '../contracts/index.js';
import { checkAdmission } from '../domain/limits.js';
import { nextUtcDay, utcDay } from '../kernel/clock.js';
import type { IAdmissionInput, IAdmissionPolicy, IRefusal } from './ports.js';

const working = (reason: TLimitReason, message: string): IRefusal => ({ reason, message });
const usedUp = (reason: TLimitReason, message: string, now: string): IRefusal => ({
  reason,
  message,
  resetsAt: nextUtcDay(now),
});

const unitsToday = async ({ project, capability, now, records }: IAdmissionInput) =>
  (await records.getDay(project.id, utcDay(now), capability)).units;

/** The default policy: the project's concurrency limit across capabilities, its daily limit per capability. */
export const projectLimitsPolicy: IAdmissionPolicy = {
  async check(input) {
    const { project, capability, records } = input;
    const refusal = checkAdmission({
      activeRuns: await records.countActiveRuns(project.id),
      unitsToday: await unitsToday(input),
      limits: project.limits,
    });
    if (refusal === 'project-runs')
      return working(refusal, 'Too many runs are active in this project');
    if (refusal === 'project-units')
      return usedUp(
        refusal,
        `The daily limit of this project for ${capability} is reached`,
        input.now,
      );
    return undefined;
  },
  allowance: async (input) =>
    Math.max(0, input.project.limits.dailyUnitLimit - (await unitsToday(input))),
};

/** A limit's own configuration, refused at assembly when it is not a whole number. */
function checkBound(name: string, value: number | undefined): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
    throw new Error(`${name} must be a non-negative integer`);
}

/**
 * `policy` with a ceiling on the runs queued or running across every project, so no tenant can take all
 * the executor and provider capacity a deployment has. A refusal is the same `quota_exceeded` as a
 * project's own limit: the caller retries later. A ceiling of 0 admits nothing, which quiesces a
 * deployment while the runs it holds finish.
 */
export function deploymentRunCap(
  maxActiveRuns: number,
  policy: IAdmissionPolicy = projectLimitsPolicy,
): IAdmissionPolicy {
  checkBound('maxActiveRuns', maxActiveRuns);
  return {
    async check(input) {
      const refusal = await policy.check(input);
      if (refusal !== undefined) return refusal;
      if ((await input.records.countAllActiveRuns(false)) >= maxActiveRuns)
        return working(
          'deployment-runs',
          'The platform is running as many runs as it can; retry shortly',
        );
      return undefined;
    },
    allowance: (input) => policy.allowance(input),
  };
}

/**
 * `policy` with ceilings on what members use for free. `maxUnitsPerDay` is shared by every account: once
 * the units of a capability settled today over all of them reach it, a run of an owned project is
 * refused until 00:00 UTC. `perAccount` also caps each account's own use over all its projects. Usage
 * is counted on the owner's mailbox as well as the project, so deleting a project or an account frees
 * nothing of either ceiling, and a new account of the same person goes on where the last one stopped.
 * Projects an operator created for no one are never refused and never counted. A ceiling of 0 admits no
 * member run. It composes with the other policies here in any order.
 */
export function memberDailyCap(
  maxUnitsPerDay: number,
  options: { perAccount?: number; policy?: IAdmissionPolicy } = {},
): IAdmissionPolicy {
  const { perAccount, policy = projectLimitsPolicy } = options;
  checkBound('maxUnitsPerDay', maxUnitsPerDay);
  checkBound('perAccount', perAccount);
  const accountLeft = async ({ accountKey, capability, now, records }: IAdmissionInput) =>
    accountKey === undefined || perAccount === undefined
      ? Infinity
      : perAccount - (await records.getDay(accountKey, utcDay(now), capability)).units;
  const sharedLeft = async ({ accountKey, capability, now, records }: IAdmissionInput) =>
    accountKey === undefined
      ? Infinity
      : maxUnitsPerDay - (await records.sumOwnedDay(utcDay(now), capability));
  return {
    async check(input) {
      const refusal = await policy.check(input);
      if (refusal !== undefined) return refusal;
      if ((await accountLeft(input)) <= 0)
        return usedUp(
          'account-units',
          'Your account used its free units for today; they reset at 00:00 UTC',
          input.now,
        );
      if ((await sharedLeft(input)) <= 0)
        return usedUp(
          'shared-units',
          'The free capacity shared by everyone is used up for today; it resets at 00:00 UTC',
          input.now,
        );
      return undefined;
    },
    async allowance(input) {
      const least = Math.min(
        (await policy.allowance(input)) ?? Infinity,
        await accountLeft(input),
        await sharedLeft(input),
      );
      return least === Infinity ? undefined : Math.max(0, least);
    },
  };
}

/**
 * `policy` with ceilings on the runs members start in a UTC day, over every capability and whatever the
 * runs used: each is kept for as long as the deployment keeps finished runs, so without one a run that
 * costs nothing would be free to fill the store. `maxRunsPerDay` is shared by every account and
 * `perAccount` caps each one's. A run is counted when it is admitted and never given back; the answer to
 * one already counted is not refused. Projects an operator created for no one are not bounded.
 */
export function memberRunCap(
  maxRunsPerDay: number,
  options: { perAccount?: number; policy?: IAdmissionPolicy } = {},
): IAdmissionPolicy {
  const { perAccount, policy = projectLimitsPolicy } = options;
  checkBound('maxRunsPerDay', maxRunsPerDay);
  checkBound('perAccount', perAccount);
  return {
    async check(input) {
      const refusal = await policy.check(input);
      if (refusal !== undefined) return refusal;
      const { accountKey } = input;
      if (accountKey === undefined || !input.newRun) return undefined;
      const day = utcDay(input.now);
      if (perAccount !== undefined) {
        const own = Object.values(await input.records.listDay(accountKey, day));
        if (own.reduce((sum, totals) => sum + totals.runs, 0) >= perAccount)
          return usedUp(
            'account-runs',
            `Your account started the ${perAccount === 1 ? 'one run' : `${perAccount} runs`} it may start in a day; it can start more from 00:00 UTC`,
            input.now,
          );
      }
      if ((await input.records.countOwnedRuns(day)) >= maxRunsPerDay)
        return usedUp(
          'shared-runs',
          'The free runs shared by everyone are used up for today; they start anew at 00:00 UTC',
          input.now,
        );
      return undefined;
    },
    allowance: (input) => policy.allowance(input),
  };
}
