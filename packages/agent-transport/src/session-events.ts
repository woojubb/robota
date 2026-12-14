/**
 * Outbound session-event subscription for the WS/WebRTC transports (split from `session-message-handler.ts` —
 * the inbound message routing stays there; this module owns the session→`TServerMessage` fan-out).
 *
 * Used by `createSessionMessageHandler` (one subscription per channel) and by the persistent
 * `SessionResumeBridge` (a SINGLE subscription that outlives per-channel handlers).
 */

import { holdOpenPrompts } from './open-prompts.js';
import { classifySessionErrorForWire } from './session-error-classification.js';

import type { TOutboundDeliver } from './outbound-delivery.js';
import type { IProtocolSession } from './protocol-session.js';
import type { TWireExecutionResult } from './wire-messages.js';
import type {
  IExecutionWorkspaceEvent,
  TBackgroundJobGroupEvent,
  TBackgroundTaskEvent,
} from '@robota-sdk/agent-interface/execution';
import type {
  TDriverId,
  TInteractiveEventName,
  TTurnSource,
} from '@robota-sdk/agent-interface/session';
import type {
  IAskRequestEvent,
  IBranchEvent,
  ICompactEvent,
  IContextFileRefreshedEvent,
  IExecutionResult,
  IPermissionRequestEvent,
  IPromptResolvedEvent,
  IPlanApprovalEvent,
  ISessionRenamedEvent,
  ISessionStatusSnapshot,
  ISessionSwitchedEvent,
  IToolState,
  IUiIntentEvent,
} from '@robota-sdk/agent-interface/session';

export type TProtocolSessionEventClassification = 'forwarded' | 'requester-routed' | 'non-surface';

/** Exhaustive protocol-owner policy over the shared session-event vocabulary. */
export const PROTOCOL_SESSION_EVENT_CLASSIFICATION = {
  text_delta: 'forwarded',
  tool_start: 'forwarded',
  tool_end: 'forwarded',
  thinking: 'forwarded',
  thinking_delta: 'non-surface',
  complete: 'forwarded',
  error: 'forwarded',
  context_update: 'forwarded',
  compact: 'forwarded',
  interrupted: 'forwarded',
  skill_activation: 'forwarded',
  background_task_event: 'forwarded',
  background_job_group_event: 'forwarded',
  execution_workspace_event: 'forwarded',
  user_message: 'forwarded',
  turn_source: 'forwarded',
  context_file_refreshed: 'forwarded',
  memory_event: 'forwarded',
  goal_event: 'non-surface',
  plan_event: 'forwarded',
  branch_event: 'forwarded',
  permission_request: 'forwarded',
  ask_request: 'forwarded',
  prompt_resolved: 'forwarded',
  ui_intent: 'requester-routed',
  session_renamed: 'forwarded',
  history_cleared: 'forwarded',
  history_rewritten: 'forwarded',
  session_switched: 'forwarded',
  status_changed: 'forwarded',
} as const satisfies Record<TInteractiveEventName, TProtocolSessionEventClassification>;

/**
 * Options for {@link subscribeSessionEvents}.
 *
 * `onDeliveryError` is NOT here. Carrier-failure containment moved to the one
 * connection-scoped {@link TOutboundDeliver} boundary this function now receives, so the fan-out and
 * every reply share a single guard instead of the fan-out having its own.
 */
export interface ISubscribeSessionEventsOptions {
  /**
   * Lazily read the SERVER-ASSIGNED driver id of THIS surface — `ui_intent` is
   * requester-routed against it (lazy because the resume bridge binds the id only after pairing).
   */
  getSurfaceDriverId?: () => TDriverId | undefined;
  /**
   * `false` leaves `permission_request` and `ask_request` unsubscribed. The session parks a prompt
   * only while someone listens for it, so a surface that may not answer must not listen: otherwise an
   * unattended session would hold a prompt nobody can settle instead of failing it closed at once.
   * Defaults to `true`.
   */
  receivePrompts?: boolean;
}

/**
 * Subscribe the session's events and forward each as a `TServerMessage` through the connection's
 * outbound boundary; returns an unsubscribe. Exported so the persistent
 * `SessionResumeBridge` can own a SINGLE subscription that outlives per-channel handlers.
 *
 * The second parameter is the boundary, not a raw sink — a carrier `send` cannot be passed
 * here, which is what keeps the fan-out and the reply paths on one guard.
 */
export function subscribeSessionEvents(
  session: IProtocolSession,
  deliver: TOutboundDeliver,
  options: ISubscribeSessionEventsOptions = {},
): () => void {
  // No local guard wrapper any more, and no event name passed alongside the message. The name
  // existed so the local guard could label a failure with it; the boundary labels with `message.type`,
  // the frame that could not be delivered. Keeping the argument would have been a parameter that
  // documents nothing and is read by nobody.
  // Stamp the ACTIVE turn's driver id onto TURN-AUTHORED events (co-drive authorship,
  // display-only), read at emit time. Only these events — background/goal/memory/execution-workspace events
  // are NOT authored by a driver turn and carry no `driverId`. `undefined` when idle or unattributed.
  const attr = (): { driverId?: TDriverId } => {
    // A plain call, not `?.() ?? undefined`. The member is required, so `null` means
    // nobody is driving — it can no longer also mean "this host cannot answer".
    const driverId = session.getActiveDriverId();
    return driverId ? { driverId } : {};
  };
  const onUserMessage = (content: string): void =>
    deliver({ type: 'user_message', content, ...attr() });
  const onTextDelta = (delta: string): void => deliver({ type: 'text_delta', delta, ...attr() });
  const onToolStart = (state: IToolState): void =>
    deliver({ type: 'tool_start', state, ...attr() });
  const onToolEnd = (state: IToolState): void => deliver({ type: 'tool_end', state, ...attr() });
  const onThinking = (isThinking: boolean): void =>
    deliver({ type: 'thinking', isThinking, ...attr() });
  const onComplete = (result: IExecutionResult): void =>
    deliver({ type: 'complete', result: withoutHistory(result), ...attr() });
  const onInterrupted = (result: IExecutionResult): void =>
    deliver({ type: 'interrupted', result: withoutHistory(result), ...attr() });
  const onError = (error: Error): void =>
    deliver({
      type: 'error',
      message: error.message,
      ...classifySessionErrorForWire(error),
      ...attr(),
    });
  const onBackgroundTaskEvent = (event: TBackgroundTaskEvent): void =>
    deliver({ type: 'background_task_event', event });
  const onBackgroundJobGroupEvent = (event: TBackgroundJobGroupEvent): void =>
    deliver({ type: 'background_job_group_event', event });
  const onExecutionWorkspace = (event: IExecutionWorkspaceEvent): void =>
    deliver({
      type: 'execution_workspace_event',
      snapshot: event.snapshot,
    });
  const onPlanEvent = (event: IPlanApprovalEvent): void => deliver({ type: 'plan_event', event });
  const onContextFileRefreshed = (event: IContextFileRefreshedEvent): void =>
    deliver({ type: 'context_file_refreshed', event });
  const onBranchEvent = (event: IBranchEvent): void => deliver({ type: 'branch_event', event });
  // Forward the transport-neutral prompt events so a remote surface can render + answer the
  // SAME permission/ask prompt; `prompt_resolved` dismisses it when another surface answered first.
  // Kept while open, so a client that attaches later can ask for it with `get-prompts`.
  const receivePrompts = options.receivePrompts ?? true;
  const openPrompts = receivePrompts ? holdOpenPrompts(session) : undefined;
  const onPermissionRequest = (event: IPermissionRequestEvent): void => {
    const frame = { type: 'permission_request', event } as const;
    openPrompts?.record(frame);
    deliver(frame);
  };
  const onAskRequest = (event: IAskRequestEvent): void => {
    const frame = { type: 'ask_request', event } as const;
    openPrompts?.record(frame);
    deliver(frame);
  };
  const onPromptResolved = (event: IPromptResolvedEvent): void => {
    openPrompts?.forget(event.id);
    deliver({ type: 'prompt_resolved', event });
  };
  // `ui_intent` is REQUESTER-ROUTED — delivered only to the surface whose
  // server-assigned driver id issued the command. An UNATTRIBUTED intent (no requester id, e.g. an
  // idle model-invoked command) is unroutable and reaches every surface — never a silent drop.
  const onUiIntent = (event: IUiIntentEvent): void => {
    if (
      event.requesterDriverId !== undefined &&
      event.requesterDriverId !== options.getSurfaceDriverId?.()
    ) {
      return; // another surface's intent — this surface never sees it (and never buffers it)
    }
    deliver({ type: 'ui_intent', event });
  };
  // BROADCAST session-state events — the host executed the rename/clear; EVERY
  // attached surface (co-driving included) reflects it. Never requester-filtered, unlike `ui_intent`.
  const onSessionRenamed = (event: ISessionRenamedEvent): void =>
    deliver({ type: 'session_renamed', event });
  const onHistoryCleared = (): void => deliver({ type: 'history_cleared' });
  // Redaction keeps every message but changes their text, so a surface re-reads rather than patches.
  const onHistoryRewritten = (): void => deliver({ type: 'history_changed', rewritten: true });
  // This surface's session is now another one; it re-reads what it shows. Only surfaces
  // subscribed to the session that moved hear it: a host that binds each connection to its own session
  // sends it to the connection that switched, never to the others.
  const onSessionSwitched = (event: ISessionSwitchedEvent): void => {
    // This connection no longer answers the previous session's prompts; it reads the new session's anew.
    openPrompts?.clear();
    deliver({ type: 'session_switched', event });
  };
  // What a client that renders the whole session (the TUI) needs beside the streamed turn.
  // The context window is pushed in the frame `get-context` answers with. A compaction, a skill
  // activation or a memory event adds history entries no streamed frame carries, so the client is
  // told the history changed and re-reads it with `get-history`; the entries themselves are not sent.
  const onContextUpdate = (state: ReturnType<IProtocolSession['getContextState']>): void =>
    deliver({ type: 'context', state });
  const onHistoryChanged = (): void => deliver({ type: 'history_changed' });
  const onCompact = (event: ICompactEvent): void =>
    deliver({
      type: 'history_changed',
      compact: {
        trigger: event.trigger,
        ...(event.before.usedPercentage !== undefined && {
          beforeUsedPercentage: event.before.usedPercentage,
        }),
        ...(event.after.usedPercentage !== undefined && {
          afterUsedPercentage: event.after.usedPercentage,
        }),
      },
    });
  const onTurnSource = (source: TTurnSource): void => deliver({ type: 'turn_source', source });
  // One client's `/mode` or `/model` shows on every client on this session, in the frame
  // `get-status` answers with.
  const onStatusChanged = (status: ISessionStatusSnapshot): void =>
    deliver({ type: 'session_status', status });

  session.on('user_message', onUserMessage);
  session.on('text_delta', onTextDelta);
  session.on('tool_start', onToolStart);
  session.on('tool_end', onToolEnd);
  session.on('thinking', onThinking);
  session.on('complete', onComplete);
  session.on('interrupted', onInterrupted);
  session.on('error', onError);
  session.on('background_task_event', onBackgroundTaskEvent);
  session.on('background_job_group_event', onBackgroundJobGroupEvent);
  session.on('execution_workspace_event', onExecutionWorkspace);
  session.on('plan_event', onPlanEvent);
  session.on('context_file_refreshed', onContextFileRefreshed);
  session.on('branch_event', onBranchEvent);
  if (receivePrompts) {
    session.on('permission_request', onPermissionRequest);
    session.on('ask_request', onAskRequest);
  }
  session.on('prompt_resolved', onPromptResolved);
  session.on('ui_intent', onUiIntent);
  session.on('session_renamed', onSessionRenamed);
  session.on('history_cleared', onHistoryCleared);
  session.on('history_rewritten', onHistoryRewritten);
  session.on('session_switched', onSessionSwitched);
  session.on('context_update', onContextUpdate);
  session.on('compact', onCompact);
  session.on('skill_activation', onHistoryChanged);
  session.on('memory_event', onHistoryChanged);
  session.on('turn_source', onTurnSource);
  session.on('status_changed', onStatusChanged);

  return (): void => {
    session.off('user_message', onUserMessage);
    session.off('text_delta', onTextDelta);
    session.off('tool_start', onToolStart);
    session.off('tool_end', onToolEnd);
    session.off('thinking', onThinking);
    session.off('complete', onComplete);
    session.off('interrupted', onInterrupted);
    session.off('error', onError);
    session.off('background_task_event', onBackgroundTaskEvent);
    session.off('background_job_group_event', onBackgroundJobGroupEvent);
    session.off('execution_workspace_event', onExecutionWorkspace);
    session.off('plan_event', onPlanEvent);
    session.off('context_file_refreshed', onContextFileRefreshed);
    session.off('branch_event', onBranchEvent);
    if (receivePrompts) {
      session.off('permission_request', onPermissionRequest);
      session.off('ask_request', onAskRequest);
    }
    session.off('prompt_resolved', onPromptResolved);
    session.off('ui_intent', onUiIntent);
    session.off('session_renamed', onSessionRenamed);
    session.off('history_cleared', onHistoryCleared);
    session.off('history_rewritten', onHistoryRewritten);
    session.off('session_switched', onSessionSwitched);
    session.off('context_update', onContextUpdate);
    session.off('compact', onCompact);
    session.off('skill_activation', onHistoryChanged);
    session.off('memory_event', onHistoryChanged);
    session.off('turn_source', onTurnSource);
    session.off('status_changed', onStatusChanged);
    openPrompts?.release();
  };
}

/** The turn's result without the session's history: that only grows, and `get-history` pages it. */
function withoutHistory(result: IExecutionResult): TWireExecutionResult {
  const { history: _history, ...rest } = result;
  return rest;
}
