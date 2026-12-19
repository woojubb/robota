/** The runs of the goals a started task made: judged and shaped by its launch, decided from what was recorded. */
import type { IRunKind } from '../../goals/runner.js';
import type { ILaunchCoordinator } from './coordinator.js';

export function createLaunchRunKind(
  launches: Pick<ILaunchCoordinator, 'mayStart' | 'shape' | 'settle'>,
  /** Work that goes on after the run has ended is kept, so a shutdown waits for it. */
  keep: (work: Promise<unknown>) => void,
): IRunKind {
  return {
    owns: (goal) => goal.launch !== undefined,
    mayStart: (goal) => launches.mayStart(goal),
    shape: (goal, run) => launches.shape(goal, run),
    // A started task's outcome is decided from what was recorded, now that its run is over.
    ended: (goal) => keep(launches.settle(goal).catch(() => undefined)),
  };
}
