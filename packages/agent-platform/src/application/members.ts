import { reservationDayKey } from '../domain/records.js';
import { systemClock, utcDay, type TClock } from '../kernel/clock.js';
import { DomainError } from '../kernel/errors.js';
import type { ISecretBox } from '../kernel/secret-box.js';
import { accountDayKey } from './account-day.js';
import type { IRunRecords, ITransactional, TReservation } from './ports.js';
import type { IMembers, IMemberUsage } from './services.js';

/** What a deployment's admission lets a UTC day hold, in units of each capability and in runs started. */
export interface IDayCeiling {
  units?: number;
  runs?: number;
}

/**
 * The ceilings a deployment's admission policy keeps on what members use. They only describe that policy
 * to the members it bounds; the policy is what refuses a run.
 */
export interface IMemberCeilings {
  reserved?: TReservation;
  /** Over all the projects of one account. */
  account?: IDayCeiling;
  /** Over every account together. */
  shared?: IDayCeiling;
}

/** What a member's project shares with its owner's other projects, and with everyone. */
export class Members implements IMembers {
  constructor(
    private readonly storage: ITransactional<
      Pick<IRunRecords, 'getProject' | 'getAccount' | 'listDay' | 'sumOwnedDay' | 'countOwnedRuns'>
    >,
    private readonly ceilings: IMemberCeilings = {},
    private readonly clock: TClock = systemClock,
    /** The ledger's, so both count a person's day under the same key. */
    private readonly secretBox?: ISecretBox,
  ) {}

  usage(projectId: string, capabilities: string[]): Promise<IMemberUsage | undefined> {
    const day = utcDay(this.clock().toISOString());
    return this.storage.transaction(async (tx) => {
      const project = await tx.getProject(projectId);
      if (!project) throw new DomainError('not_found', 'Project not found');
      if (project.ownerId === undefined) return undefined;
      const reserved = this.ceilings.reserved?.(project.ownerId, projectId);
      const account = reserved?.account ?? this.ceilings.account;
      const shared = reserved ? undefined : this.ceilings.shared;
      const runsUsedUp =
        shared?.runs !== undefined && (await tx.countOwnedRuns(day)) >= shared.runs;
      const sharedUsedUp: string[] = [];
      for (const capability of capabilities)
        if (
          runsUsedUp ||
          (shared?.units !== undefined && (await tx.sumOwnedDay(day, capability)) >= shared.units)
        )
          sharedUsedUp.push(capability);
      return {
        ...(reserved
          ? {
              dailyUnitLimit: reserved.project.units,
              maxConcurrentRuns: reserved.project.concurrent,
              dailyRunLimit: reserved.project.runs,
              admitted: await tx.listDay(reservationDayKey(projectId), day),
            }
          : {}),
        account: {
          ...(account?.units !== undefined ? { dailyUnitLimit: account.units } : {}),
          ...(account?.runs !== undefined ? { dailyRunLimit: account.runs } : {}),
          capabilities: await tx.listDay(
            await accountDayKey(tx, project.ownerId, this.secretBox, !!reserved),
            day,
          ),
        },
        sharedUsedUp,
      };
    });
  }
}
