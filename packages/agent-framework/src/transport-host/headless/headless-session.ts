import type { TExecutionProvider, TModelEffortSelection } from '@robota-sdk/agent-core';
import type {
  ISessionCommands,
  ISessionConversationRead,
  ISessionEvents,
  ISessionExecutionState,
  ISessionGoal,
  ISessionIdentity,
  ISessionTurnControl,
  ISessionTurnSubmission,
} from '@robota-sdk/agent-interface/session';

/** What a headless run reads from the session to report its effort. */
export interface IHeadlessEffortSource {
  getModelId(): string | undefined;
  getModelEffort(): TModelEffortSelection;
  getExecutionProvider(): TExecutionProvider;
}

/** Session roles required by the headless runner and transport. */
export interface IHeadlessSession
  extends
    ISessionTurnSubmission,
    ISessionEvents,
    ISessionCommands,
    ISessionGoal,
    Pick<ISessionTurnControl, 'abort'>,
    Pick<ISessionExecutionState, 'isExecuting'>,
    Pick<ISessionConversationRead, 'getFullHistory'>,
    Omit<ISessionIdentity, 'getSession'> {
  /** Resolves once the session can be read, or rejects with why it never will be; absent, it already can. */
  whenInitialized?(): Promise<void>;
  /** Rejects when git may no longer be used in the workspace as the goal found it; absent, nothing tells. */
  confirmGoalSettings?(signal: AbortSignal): Promise<void>;
  /**
   * The effort source is read only when the run reports effort. A session that never started throws
   * the very error that ended its start, which is how a result tells a setup that failed from a call
   * that did.
   */
  getSession(): ReturnType<ISessionIdentity['getSession']> & Partial<IHeadlessEffortSource>;
}
