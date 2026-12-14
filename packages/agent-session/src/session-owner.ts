import type { IManagedExecutionRead, TToolParameters } from '@robota-sdk/agent-core';

/**
 * The stamp the Session writes on every journaled frame to say whose authority it ran under. The
 * Session alone writes it and the Session alone judges it, so changing what it means is a change
 * here and never in the core that carries it.
 */
export const SESSION_OWNER_KIND = 'agent-session';
export const SESSION_OWNER_VERSION = 1;

export interface ISessionOwnerState {
  readonly sessionId: string;
  readonly cwd: string;
  readonly peerTurn: boolean;
  readonly executionId: string;
}

export function sessionOwnerStamp(state: ISessionOwnerState): {
  kind: string;
  version: number;
  state: TToolParameters;
} {
  return {
    kind: SESSION_OWNER_KIND,
    version: SESSION_OWNER_VERSION,
    state: {
      sessionId: state.sessionId,
      cwd: state.cwd,
      peerTurn: state.peerTurn,
      executionId: state.executionId,
    },
  };
}

/** Whether every frame of a read carries this Session's stamp for the conversation and execution. */
export function framesAreOwnedBySession(
  read: Pick<IManagedExecutionRead, 'owners'>,
  expected: Pick<ISessionOwnerState, 'sessionId' | 'cwd' | 'executionId'>,
): boolean {
  return read.owners.every(
    (owner) =>
      owner?.kind === SESSION_OWNER_KIND &&
      owner.version === SESSION_OWNER_VERSION &&
      owner.state.sessionId === expected.sessionId &&
      owner.state.cwd === expected.cwd &&
      owner.state.executionId === expected.executionId,
  );
}
