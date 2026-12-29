import { reservationDayKey } from '../domain/records.js';
import { nextUtcDay, utcDay } from '../kernel/clock.js';
import type { IAdmissionInput, IAdmissionPolicy, ICapacityLimits, TReservation } from './ports.js';

async function available(input: IAdmissionInput, select: TReservation) {
  const { project, accountKey, records, now, capability } = input;
  if (!project.ownerId || !accountKey) return undefined;
  const limits = select(project.ownerId, project.id);
  if (!limits) return undefined;
  const active = await records.activeReservations(project.ownerId);
  const projectActive = active.filter((run) => run.projectId === project.id);
  const day = utcDay(now);
  const balance = async (
    key: string,
    { units, concurrent }: ICapacityLimits,
    runs: typeof active,
  ) => {
    const totals = await records.listDay(key, day);
    const settled = totals[capability]?.units ?? 0;
    const holds = runs.filter((run) => run.capability === capability && run.held > 0);
    const held = holds.reduce((sum, run) => sum + run.held, 0);
    // A queued segment still needs its share. Only positive holds on this capability have
    // already taken one. Recompute both the budget and the divisor on every claim.
    const slots = concurrent - holds.length;
    const available = Math.max(0, units - settled - held);
    return {
      active: runs.length,
      starts: Object.values(totals).reduce((sum, total) => sum + total.runs, 0),
      remaining: units - settled,
      available,
      share: slots > 0 ? Math.ceil(available / slots) : 0,
    };
  };
  return {
    limits,
    project: await balance(reservationDayKey(project.id), limits.project, projectActive),
    account: await balance(accountKey, limits.account, active),
  };
}

/**
 * Route a host's assigned projects into a separate pool. The host selects by directory identity,
 * never by a request flag. Answers and redispatches keep the admitting pool. Revocation prevents
 * a new segment from using its former reservation or silently moving onto shared capacity.
 */
export function withReservedCapacity(
  shared: IAdmissionPolicy,
  { maxActiveRuns, select }: { maxActiveRuns: number; select: TReservation },
): IAdmissionPolicy {
  if (!Number.isSafeInteger(maxActiveRuns) || maxActiveRuns < 0)
    throw new Error('maxActiveRuns must be a non-negative integer');
  return {
    reserved: select,
    async check(input) {
      if (!input.reserved) return shared.check(input);
      const state = await available(input, select);
      if (!state) return { reason: 'reservation-unavailable', message: 'Reservation unavailable' };
      const { project, account, limits } = state;
      if (project.active >= limits.project.concurrent)
        return { reason: 'project-runs', message: 'Too many runs are active in this project' };
      if (account.active >= limits.account.concurrent)
        return {
          reason: 'account-active-runs',
          message: 'Too many runs are active in this account',
        };
      if ((await input.records.countAllActiveRuns(true)) >= maxActiveRuns)
        return { reason: 'deployment-runs', message: 'All reserved executors are busy' };
      const resetsAt = nextUtcDay(input.now);
      if (input.newRun && project.starts >= limits.project.runs)
        return {
          reason: 'project-daily-runs',
          message: 'Project daily run limit reached',
          resetsAt,
        };
      if (input.newRun && account.starts >= limits.account.runs)
        return { reason: 'account-runs', message: 'Account daily run limit reached', resetsAt };
      if (project.remaining <= 0)
        return { reason: 'project-units', message: 'Project daily unit limit reached', resetsAt };
      if (account.remaining <= 0)
        return { reason: 'account-units', message: 'Account daily unit limit reached', resetsAt };
      if (!project.available || !account.available)
        return { reason: 'units-held', message: 'Running segments hold all remaining units' };
      return undefined;
    },
    async allowance(input) {
      if (!input.reserved) return shared.allowance(input);
      const state = await available(input, select);
      if (!state) return 0;
      return Math.min(state.project.share, state.account.share);
    },
  };
}
