import { writeProcessWarning } from '../terminal-output/for-person.js';

import type { ILocalPeerPresence } from './local-peer-presence.js';

type TActivityStatus = 'working' | 'needs-input' | 'idle' | undefined;

interface IObservedChannel {
  readonly isActiveForPeerStatus: boolean;
  getSession(): { getLocalActivityStatus(): TActivityStatus };
}

/** A passive snapshot reader: never becomes a permission/ask answering surface. */
export function bindLocalPeerStatus(
  presence: Pick<ILocalPeerPresence, 'publishStatus'>,
  channel: IObservedChannel,
  report: (message: string) => void = writeProcessWarning,
): () => void {
  let lastStatus: TActivityStatus;
  let reportedFailure = false;
  let needsRetry = false;
  const publish = (status: TActivityStatus): void => {
    if (status === lastStatus && !needsRetry) return;
    try {
      presence.publishStatus(status);
      lastStatus = status;
      needsRetry = false;
      reportedFailure = false;
    } catch (error) {
      needsRetry = true;
      if (reportedFailure) return;
      reportedFailure = true;
      report(`Local peer activity publication failed: ${String(error)}`);
    }
  };
  const sample = (): void => {
    if (!channel.isActiveForPeerStatus) {
      publish(undefined);
      return;
    }
    try {
      publish(channel.getSession().getLocalActivityStatus());
    } catch (error) {
      publish(undefined);
      if (reportedFailure) return;
      reportedFailure = true;
      report(`Local peer activity observation failed: ${String(error)}`);
    }
  };
  sample();
  const timer = setInterval(sample, 250);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    try {
      presence.publishStatus(undefined);
    } catch (error) {
      report(`Local peer activity reset failed: ${String(error)}`);
    }
  };
}
