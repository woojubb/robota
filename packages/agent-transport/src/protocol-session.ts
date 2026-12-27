import type {
  ISessionAgentJobs,
  ISessionBackgroundGroups,
  ISessionBackgroundTasks,
  ISessionCommands,
  ISessionConversationRead,
  ISessionDriverAttribution,
  ISessionEvents,
  ISessionExecutionDetail,
  ISessionExecutionState,
  ISessionExecutionWorkspace,
  ISessionProjectRead,
  ISessionPromptResolution,
  ISessionQueueInspection,
  ISessionRuntimeTools,
  ISessionSelfPacedLoopControl,
  ISessionStatusRead,
  ISessionToolAppViews,
  ISessionTurnControl,
  ISessionTurnSubmission,
} from '@robota-sdk/agent-interface/session';

/** Session roles required by the shared WebSocket/WebRTC protocol. */
export interface IProtocolSession
  extends
    ISessionTurnSubmission,
    ISessionTurnControl,
    ISessionCommands,
    ISessionStatusRead,
    ISessionEvents,
    ISessionPromptResolution,
    ISessionConversationRead,
    ISessionExecutionState,
    ISessionDriverAttribution,
    ISessionBackgroundTasks,
    ISessionBackgroundGroups,
    ISessionExecutionWorkspace,
    ISessionExecutionDetail,
    ISessionSelfPacedLoopControl,
    // The agent switcher's read (`listAgentDefinitions`/`getDefaultAgentType`) — the
    // group's write members (`spawnAgentJob` and friends) stay unused by any wire handler; they run
    // only through `executeCommand`, same as every other command-only write.
    ISessionAgentJobs,
    // A driving surface that hosts an app view runs one runtime tool for it (`call-app-tool`) and
    // reads a finished call's view (`read-app-view`).
    ISessionRuntimeTools,
    ISessionToolAppViews,
    Partial<ISessionQueueInspection> {
  /** A movable connection slot shares the live prompt owner's identity. Never serialized. */
  getPromptScope?(): object;
}

/**
 * A protocol session that ALSO answers the Project panel's reads. `Partial` (not a fourth
 * mandatory role on {@link IProtocolSession} itself) deliberately: every existing test double and
 * every other host that builds an `IProtocolSession` keeps type-checking unchanged, and the panel's
 * three methods are runtime-probed (`typeof session.readProjectStatus === 'function'`) rather than
 * assumed — `InteractiveSession` (the one production implementation) provides all three, satisfying
 * this type with no further wiring.
 */
export type TProjectReadCapableSession = IProtocolSession & Partial<ISessionProjectRead>;
