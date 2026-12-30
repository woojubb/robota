import type { IExecutionResult, ISessionEvents } from '@robota-sdk/agent-interface/session';

export interface ISessionTerminalHandlers {
  readonly onComplete: (result: IExecutionResult) => void;
  readonly onInterrupted: (result: IExecutionResult) => void;
  readonly onError: (error: Error) => void;
}

/** Pair every terminal listener with its removal, regardless of how submission settles. */
export function subscribeSessionTermination(
  session: ISessionEvents,
  { onComplete, onInterrupted, onError }: ISessionTerminalHandlers,
): () => void {
  session.on('complete', onComplete);
  session.on('interrupted', onInterrupted);
  session.on('error', onError);
  return () => {
    session.off('complete', onComplete);
    session.off('interrupted', onInterrupted);
    session.off('error', onError);
  };
}
