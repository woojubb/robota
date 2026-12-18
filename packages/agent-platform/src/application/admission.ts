import { checkAdmission } from '../domain/limits.js';
import { accountUsageKey } from '../domain/records.js';
import { utcDay } from '../kernel/clock.js';
import type { IAdmissionInput, IAdmissionPolicy } from './ports.js';

/** The default policy: the project's concurrency limit across capabilities, its daily limit per capability. */
export const projectLimitsPolicy: IAdmissionPolicy = {
  async check({ project, capability, now, records }: IAdmissionInput) {
    const refusal = checkAdmission({
      activeRuns: await records.countActiveRuns(project.id),
      unitsToday: (await records.getDay(project.id, utcDay(now), capability)).units,
      limits: project.limits,
    });
    if (refusal === 'concurrency') return 'Too many runs are active in this project';
    if (refusal === 'daily_units')
      return `The daily limit of this project for ${capability} is reached`;
    return undefined;
  },
};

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
  if (!Number.isSafeInteger(maxActiveRuns) || maxActiveRuns < 0)
    throw new Error('maxActiveRuns must be a non-negative integer');
  return {
    async check(input) {
      const refusal = await policy.check(input);
      if (refusal !== undefined) return refusal;
      if ((await input.records.countAllActiveRuns()) >= maxActiveRuns)
        return 'The platform is running as many runs as it can; retry shortly';
      return undefined;
    },
  };
}

/**
 * `policy` with ceilings on what members use for free. `maxUnitsPerDay` is shared by every account: once
 * the units of a capability settled today over all of them reach it, a run of an owned project is
 * refused until 00:00 UTC. `perAccount` also caps each account's own use over all its projects. Usage
 * is counted on the account as well as the project, so deleting a project frees nothing of either
 * ceiling, and deleting an account frees nothing of the shared one. A new account, even for the same
 * address, starts its own count: the shared ceiling is what bounds everyone. Projects an operator
 * created for no one are never refused and never counted. A ceiling of 0 admits no member run. It
 * composes with `deploymentRunCap` in either order.
 */
export function memberDailyCap(
  maxUnitsPerDay: number,
  options: { perAccount?: number; policy?: IAdmissionPolicy } = {},
): IAdmissionPolicy {
  const policy = options.policy ?? projectLimitsPolicy;
  const perAccount = options.perAccount;
  if (!Number.isSafeInteger(maxUnitsPerDay) || maxUnitsPerDay < 0)
    throw new Error('maxUnitsPerDay must be a non-negative integer');
  if (perAccount !== undefined && (!Number.isSafeInteger(perAccount) || perAccount < 0))
    throw new Error('perAccount must be a non-negative integer');
  return {
    async check(input) {
      const refusal = await policy.check(input);
      if (refusal !== undefined) return refusal;
      const { ownerId } = input.project;
      if (ownerId === undefined) return undefined;
      const day = utcDay(input.now);
      if (
        perAccount !== undefined &&
        (await input.records.getDay(accountUsageKey(ownerId), day, input.capability)).units >=
          perAccount
      )
        return 'Your account used its free units for today; they reset at 00:00 UTC';
      if ((await input.records.sumOwnedDay(day, input.capability)) >= maxUnitsPerDay)
        return 'The free capacity shared by everyone is used up for today; it resets at 00:00 UTC';
      return undefined;
    },
  };
}
