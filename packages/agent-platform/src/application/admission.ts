import { checkAdmission } from '../domain/limits.js';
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
