import type { IWorkspaceRootBrokerTimers } from '../../workspace-root-broker.js';

/** Broker timers that run only when the test says so. */
export function manualTimers() {
  const scheduled = new Set<() => void>();
  const timers: IWorkspaceRootBrokerTimers = {
    setRepeating(callback) {
      scheduled.add(callback);
      return { clear: () => void scheduled.delete(callback), unref: () => undefined };
    },
  };
  /** Runs every check that is still scheduled once. */
  const tick = (): void => {
    for (const callback of [...scheduled]) callback();
  };
  return { timers, tick };
}
