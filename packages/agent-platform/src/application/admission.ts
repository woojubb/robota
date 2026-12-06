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
