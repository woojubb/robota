/**
 * The runtime host's current session, behind one stable object.
 *
 * A host that can change its session keeps every consumer on this slot instead of on a session:
 * transports, supervised control and the rename hook close over the slot once, and each call reaches
 * whichever session is current. Listeners are the one thing a plain forwarder cannot carry across a
 * change, so the slot keeps them itself and moves them onto the next session when it takes over.
 */

import type {
  IInteractiveSession,
  IInteractiveSessionEvents,
  TInteractiveEventName,
} from '@robota-sdk/agent-interface/session';
import type { InteractiveSession } from '../interactive/interactive-session.js';
import type { ISessionToLeave } from './session-shutdown.js';

type THandler = (...args: never[]) => void;

/**
 * A stable {@link IInteractiveSession} that forwards every member to the current session. `moveTo`
 * makes another session current and leaves the previous one running: it may have others on it, and a
 * host that is done with it shuts it down itself (`shutdownSessionBounded`). Listeners move to the next
 * session and only this slot's listeners receive `session_switched`.
 */
export class SessionSlot<
  TSession extends IInteractiveSession = InteractiveSession,
> implements IInteractiveSession {
  private currentSession: TSession;
  private readonly listeners = new Map<TInteractiveEventName, Set<THandler>>();

  constructor(initial: TSession) {
    this.currentSession = initial;
  }

  /** The session every call reaches now. Read it at call time; it changes on `moveTo`. */
  get current(): TSession {
    return this.currentSession;
  }

  /** A connection has its own slot, but open questions belong to the session it drives. */
  getPromptScope(): object {
    return this.currentSession;
  }

  /**
   * Make `next` the current session and leave the previous one running: another slot, or nobody,
   * may still be on it. Listeners registered on this slot move to `next`, then this slot's listeners
   * — and no one else's — receive `session_switched`.
   */
  moveTo(
    next: TSession,
    beforeNotify?: () => void,
    onNotifyError?: (error: unknown) => void,
  ): void {
    const moved = this.swap(next);
    if (moved === undefined) return;
    try {
      beforeNotify?.();
    } catch (error) {
      this.swap(moved.previous);
      throw error;
    }
    this.emitSwitched(moved.sessionId, onNotifyError);
  }

  /** Move the listeners onto `next` and make it current; `undefined` when it already is. */
  private swap(next: TSession): { previous: TSession; sessionId: string } | undefined {
    const previous = this.currentSession;
    if (next === previous) return undefined;
    // Read before anything moves: a session that cannot name itself must not half-move the slot.
    const sessionId = next.getSession().getSessionId();
    for (const [event, handlers] of this.listeners) {
      for (const handler of handlers) {
        previous.off(event, handler as IInteractiveSessionEvents[typeof event]);
        next.on(event, handler as IInteractiveSessionEvents[typeof event]);
      }
    }
    this.currentSession = next;
    return { previous, sessionId };
  }

  private emitSwitched(sessionId: string, onError?: (error: unknown) => void): void {
    for (const handler of [...(this.listeners.get('session_switched') ?? [])]) {
      try {
        (handler as IInteractiveSessionEvents['session_switched'])({ sessionId });
      } catch (error) {
        if (onError === undefined) throw error;
        onError(error);
      }
    }
  }

  on<E extends TInteractiveEventName>(event: E, handler: IInteractiveSessionEvents[E]): void {
    let handlers = this.listeners.get(event);
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(event, handlers);
    }
    handlers.add(handler as THandler);
    this.currentSession.on(event, handler);
  }

  off<E extends TInteractiveEventName>(event: E, handler: IInteractiveSessionEvents[E]): void {
    this.listeners.get(event)?.delete(handler as THandler);
    this.currentSession.off(event, handler);
  }

  get isInitialized(): boolean {
    return this.currentSession.isInitialized;
  }

  shutdown: IInteractiveSession['shutdown'] = (...args) => this.currentSession.shutdown(...args);
  /** Ends the current session's claim on its record, for a host that gave up waiting on its shutdown. */
  releaseSessionClaim = (): void =>
    (this.currentSession as ISessionToLeave).releaseSessionClaim?.();
  submit: IInteractiveSession['submit'] = (...args) => this.currentSession.submit(...args);
  abort: IInteractiveSession['abort'] = (...args) => this.currentSession.abort(...args);
  cancelQueue: IInteractiveSession['cancelQueue'] = (...args) =>
    this.currentSession.cancelQueue(...args);
  setGoal: IInteractiveSession['setGoal'] = (...args) => this.currentSession.setGoal(...args);
  getGoalState: IInteractiveSession['getGoalState'] = (...args) =>
    this.currentSession.getGoalState(...args);
  cancelGoal: IInteractiveSession['cancelGoal'] = (...args) =>
    this.currentSession.cancelGoal(...args);
  isExecuting: IInteractiveSession['isExecuting'] = (...args) =>
    this.currentSession.isExecuting(...args);
  getPendingPrompt: IInteractiveSession['getPendingPrompt'] = (...args) =>
    this.currentSession.getPendingPrompt(...args);
  getPendingCount: IInteractiveSession['getPendingCount'] = (...args) =>
    this.currentSession.getPendingCount(...args);
  getPendingHasTextAttachments = (): boolean =>
    this.currentSession.getPendingHasTextAttachments?.() ?? false;
  getPendingQueueRevision = (): string | undefined =>
    this.currentSession.getPendingQueueRevision?.();
  getActiveDriverId: IInteractiveSession['getActiveDriverId'] = (...args) =>
    this.currentSession.getActiveDriverId(...args);
  getMessages: IInteractiveSession['getMessages'] = (...args) =>
    this.currentSession.getMessages(...args);
  getFullHistory: IInteractiveSession['getFullHistory'] = (...args) =>
    this.currentSession.getFullHistory(...args);
  getMessagesDisplay: IInteractiveSession['getMessagesDisplay'] = (...args) =>
    this.currentSession.getMessagesDisplay(...args);
  getContextState: IInteractiveSession['getContextState'] = (...args) =>
    this.currentSession.getContextState(...args);
  getSession: IInteractiveSession['getSession'] = (...args) =>
    this.currentSession.getSession(...args);
  getCwd: IInteractiveSession['getCwd'] = (...args) => this.currentSession.getCwd(...args);
  executeCommand: IInteractiveSession['executeCommand'] = (...args) =>
    this.currentSession.executeCommand(...args);
  listCommands: IInteractiveSession['listCommands'] = (...args) =>
    this.currentSession.listCommands(...args);
  listSkills: IInteractiveSession['listSkills'] = (...args) =>
    this.currentSession.listSkills(...args);
  getStatusSnapshot: IInteractiveSession['getStatusSnapshot'] = (...args) =>
    this.currentSession.getStatusSnapshot(...args);
  listModels: IInteractiveSession['listModels'] = (...args) =>
    this.currentSession.listModels(...args);
  listRuntimeTools: IInteractiveSession['listRuntimeTools'] = (...args) =>
    this.currentSession.listRuntimeTools(...args);
  invokeRuntimeTool: IInteractiveSession['invokeRuntimeTool'] = (...args) =>
    this.currentSession.invokeRuntimeTool(...args);
  readToolAppView: IInteractiveSession['readToolAppView'] = (...args) =>
    this.currentSession.readToolAppView(...args);
  resolvePermission: IInteractiveSession['resolvePermission'] = (...args) =>
    this.currentSession.resolvePermission(...args);
  resolveAsk: IInteractiveSession['resolveAsk'] = (...args) =>
    this.currentSession.resolveAsk(...args);
  listBackgroundTasks: IInteractiveSession['listBackgroundTasks'] = (...args) =>
    this.currentSession.listBackgroundTasks(...args);
  getBackgroundTask: IInteractiveSession['getBackgroundTask'] = (...args) =>
    this.currentSession.getBackgroundTask(...args);
  cancelBackgroundTask: IInteractiveSession['cancelBackgroundTask'] = (...args) =>
    this.currentSession.cancelBackgroundTask(...args);
  closeBackgroundTask: IInteractiveSession['closeBackgroundTask'] = (...args) =>
    this.currentSession.closeBackgroundTask(...args);
  sendBackgroundTask: IInteractiveSession['sendBackgroundTask'] = (...args) =>
    this.currentSession.sendBackgroundTask(...args);
  readBackgroundTaskLog: IInteractiveSession['readBackgroundTaskLog'] = (...args) =>
    this.currentSession.readBackgroundTaskLog(...args);
  listBackgroundJobGroups: IInteractiveSession['listBackgroundJobGroups'] = (...args) =>
    this.currentSession.listBackgroundJobGroups(...args);
  getBackgroundJobGroup: IInteractiveSession['getBackgroundJobGroup'] = (...args) =>
    this.currentSession.getBackgroundJobGroup(...args);
  createBackgroundJobGroup: IInteractiveSession['createBackgroundJobGroup'] = (...args) =>
    this.currentSession.createBackgroundJobGroup(...args);
  waitBackgroundJobGroup: IInteractiveSession['waitBackgroundJobGroup'] = (...args) =>
    this.currentSession.waitBackgroundJobGroup(...args);
  getExecutionWorkspaceSnapshot: IInteractiveSession['getExecutionWorkspaceSnapshot'] = (...args) =>
    this.currentSession.getExecutionWorkspaceSnapshot(...args);
  readExecutionWorkspaceDetail: IInteractiveSession['readExecutionWorkspaceDetail'] = (...args) =>
    this.currentSession.readExecutionWorkspaceDetail(...args);
  stopWaitingSelfPacedLoop: IInteractiveSession['stopWaitingSelfPacedLoop'] = (...args) =>
    this.currentSession.stopWaitingSelfPacedLoop(...args);
  listAgentDefinitions: IInteractiveSession['listAgentDefinitions'] = (...args) =>
    this.currentSession.listAgentDefinitions(...args);
  getDefaultAgentType: IInteractiveSession['getDefaultAgentType'] = (...args) =>
    this.currentSession.getDefaultAgentType(...args);
  setDefaultAgentType: IInteractiveSession['setDefaultAgentType'] = (...args) =>
    this.currentSession.setDefaultAgentType(...args);
  listAgentJobs: IInteractiveSession['listAgentJobs'] = (...args) =>
    this.currentSession.listAgentJobs(...args);
  spawnAgentJob: IInteractiveSession['spawnAgentJob'] = (...args) =>
    this.currentSession.spawnAgentJob(...args);
  sendAgentJob: IInteractiveSession['sendAgentJob'] = (...args) =>
    this.currentSession.sendAgentJob(...args);
  cancelAgentJob: IInteractiveSession['cancelAgentJob'] = (...args) =>
    this.currentSession.cancelAgentJob(...args);
  closeAgentJob: IInteractiveSession['closeAgentJob'] = (...args) =>
    this.currentSession.closeAgentJob(...args);
}
