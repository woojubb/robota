/**
 * Carrier-neutral session message adapter.
 *
 * Framework-agnostic: works with any transport implementation via
 * send/onMessage callbacks. No dependency on a carrier library.
 *
 * Protocol: JSON messages with { type, ...payload } structure.
 * Server pushes IProtocolSession events to client in real-time.
 */

import {
  handleAppToolMessage,
  handleAppViewMessage,
  isAppToolMessage,
  isAppViewMessage,
  type IAppMessageOptions,
} from './app-tool-messages.js';
import {
  handleBackgroundControlMessage,
  handleBackgroundQueryMessage,
} from './background-messages.js';
import { handleLoopControlMessage, isLoopControlMessage } from './loop-control-messages.js';
import { parseClientMessage } from './message-parser.js';
import { handleProjectReadMessage, isProjectReadMessage } from './project-read-messages.js';
import {
  handleSessionDeleteMessage,
  handleSessionDirectoryMessage,
  handleSessionRenameMessage,
  isSessionDeleteMessage,
  isSessionDirectoryMessage,
  isSessionRenameMessage,
} from './session-directory-messages.js';
import { subscribeSessionEvents } from './session-events.js';
import {
  handleSessionQueryMessage,
  isSessionQueryMessage,
  pendingFrame,
} from './session-query-messages.js';
import { handleSettingsMessage, isSettingsMessage } from './settings-messages.js';
import { handleSurfaceRoleMessage } from './surface-role.js';
import { readTextAttachments } from './submit-attachments.js';
import { handleUsageQueryMessage } from './usage-messages.js';

import type { TOutboundDeliver } from './outbound-delivery.js';
import type { IProtocolSession, TProjectReadCapableSession } from './protocol-session.js';
import type { ISettingsReporter } from './settings-messages.js';
import type { IUsageQueryReporters } from './usage-messages.js';
import type { TClientMessage, TSessionSurfaceRole } from './wire-messages.js';
import type { TCommandSurfaceLocality } from '@robota-sdk/agent-interface/command';
import type { TUsageSurface } from '@robota-sdk/agent-interface/analytics';
import type { ISessionDirectory, TDriverId } from '@robota-sdk/agent-interface/session';

// Outbound session→TServerMessage fan-out (incl. requester-routed `ui_intent`) lives in
// `session-events.ts`; re-exported here for the bridge and existing importers.
export { subscribeSessionEvents } from './session-events.js';
export type { ISubscribeSessionEventsOptions } from './session-events.js';
export { parseClientMessage } from './message-parser.js';

export interface ISessionMessageHandlerOptions {
  /** IProtocolSession to expose — `Partial<ISessionProjectRead>` is probed, not assumed. */
  session: TProjectReadCapableSession;
  /**
   * The CARRIER's connection-scoped outbound delivery boundary — not a raw `send`, and not a
   * `send` plus an error callback for this handler to assemble into one. The carrier owns both the sink
   * and the "what does a failed send mean for this connection" policy, so it builds the boundary and
   * passes it down; the raw sink never crosses this parameter, which is what stops a future reply family
   * from reaching the wire unguarded.
   */
  deliver: TOutboundDeliver;
  /**
   * The SERVER-ASSIGNED driver id for THIS remote surface (the paired device's `deviceId`).
   * Injected into
   * every inbound `submit`/`command`/prompt-response so a co-drive turn/answer is attributed to this driver —
   * a client-supplied driver id is NEVER trusted. Absent → unattributed (the session defaults to the owner).
   */
  driverId?: TDriverId;
  /** Trusted carrier-owned product surface, kept separate from driver identity. */
  surface?: TUsageSurface;
  /** Carrier-decided role of this connection; defaults to `drive`. The client never chooses it here. */
  role?: TSessionSurfaceRole;
  /** Host-owned cross-session read model. The protocol only correlates and carries its result. */
  personalUsageReporter?: NonNullable<IUsageQueryReporters['personalUsageReporter']>;
  /** Host-owned current-session trace/cost producer for the pre-existing message family. */
  usageReporter?: NonNullable<IUsageQueryReporters['usageReporter']>;
  /** Host-owned stored-session producer used by cross-session drill-down. */
  storedSessionUsageReporter?: NonNullable<IUsageQueryReporters['storedSessionUsageReporter']>;
  /** Host-owned session directory: list, start and switch the host's sessions. */
  sessionDirectory?: ISessionDirectory;
  /** Host-owned read/write for the GUI Settings screen. */
  settingsReporter?: ISettingsReporter;
  /** Accept bounded browser text uploads on this product's admitted connections. */
  textAttachmentsEnabled?: boolean;
  /**
   * Carrier-decided, like `role` — whether THIS carrier's connections are
   * provably on this machine. The loopback WS carrier is `'local'`; the device-mesh/WebRTC carrier
   * sets `'remote'`. Absent → `'local'`, forwarded to `executeCommand` and the settings reporter so a
   * command that runs code from outside the session (installing a plugin) can refuse a remote device.
   */
  commandSurfaceLocality?: TCommandSurfaceLocality;
  /**
   * The most bytes one frame answering an app tool call or view read may take, for a carrier whose
   * channel carries less than the inbound limit (a WebRTC data channel). An answer over it is
   * replaced by a `protocol_error` before it reaches any buffer. Defaults to the inbound limit less
   * a margin for a carrier that stamps frames afterwards.
   */
  maxFrameBytes?: number;
}

/**
 * Create a carrier-neutral message handler for an IProtocolSession.
 *
 * Returns:
 * - `onMessage(data)`: call this when the WebSocket receives a message
 * - `cleanup()`: call this when the WebSocket disconnects
 *
 * Usage:
 * ```typescript
 * const delivery = createOutboundDelivery(
 *   (msg) => ws.send(JSON.stringify(msg)),
 *   () => ws.close(1011, 'Outbound delivery failed'),
 *   () => ws.bufferedAmount,
 * );
 * const { onMessage, cleanup } = createSessionMessageHandler({ session: interactiveSession, deliver: delivery });
 *
 * ws.on('message', (data) => onMessage(String(data)));
 * ws.on('close', cleanup);
 * ```
 */
export function createSessionMessageHandler(options: ISessionMessageHandlerOptions): {
  onMessage: (data: string) => void;
  cleanup: () => void;
} {
  const role = options.role ?? 'drive';
  const unsubscribe = subscribeSessionEvents(options.session, options.deliver, {
    getSurfaceDriverId: () => options.driverId,
    receivePrompts: role === 'drive',
  });
  // One per connection: when the connection goes, work it started for a hosted app view (a tool call
  // waiting on its permission prompt) is cancelled, so the prompt is withdrawn instead of left open.
  const connection = new AbortController();
  const cleanup = (): void => {
    connection.abort();
    unsubscribe();
  };
  const onMessage = createMessageHandler(
    options.session,
    options.deliver,
    options.driverId,
    {
      personalUsageReporter: options.personalUsageReporter,
      usageReporter: options.usageReporter,
      storedSessionUsageReporter: options.storedSessionUsageReporter,
    },
    options.surface,
    role,
    options.sessionDirectory,
    options.settingsReporter,
    options.commandSurfaceLocality,
    {
      signal: connection.signal,
      ...(options.maxFrameBytes !== undefined ? { maxFrameBytes: options.maxFrameBytes } : {}),
    },
    options.textAttachmentsEnabled,
  );

  return { onMessage, cleanup };
}

function createMessageHandler(
  session: TProjectReadCapableSession,
  deliver: TOutboundDeliver,
  driverId?: TDriverId,
  reporters: IUsageQueryReporters = EMPTY_USAGE_REPORTERS,
  surface?: TUsageSurface,
  role: TSessionSurfaceRole = 'drive',
  sessionDirectory?: ISessionDirectory,
  settingsReporter?: ISettingsReporter,
  commandSurfaceLocality?: TCommandSurfaceLocality,
  appMessages?: IAppMessageOptions,
  textAttachmentsEnabled = false,
): (data: string) => void {
  return (data: string): void => {
    const msg = parseClientMessage(data, deliver);
    if (!msg) return;
    if (handleSurfaceRoleMessage(role, msg, deliver)) return;
    handleClientMessage(
      session,
      deliver,
      msg,
      driverId,
      reporters,
      surface,
      sessionDirectory,
      settingsReporter,
      commandSurfaceLocality,
      appMessages,
      textAttachmentsEnabled,
    );
  };
}

const EMPTY_USAGE_REPORTERS: IUsageQueryReporters = {
  personalUsageReporter: undefined,
  usageReporter: undefined,
  storedSessionUsageReporter: undefined,
};

/**
 * Route a parsed client message to the session (control/query/background/prompt-response). Exported so
 * the {@link SessionResumeBridge} can intercept `resume`/`ack` itself and delegate everything else here.
 */
export function handleClientMessage(
  session: TProjectReadCapableSession,
  deliver: TOutboundDeliver,
  msg: TClientMessage,
  driverId?: TDriverId,
  reporters: IUsageQueryReporters = EMPTY_USAGE_REPORTERS,
  surface?: TUsageSurface,
  sessionDirectory?: ISessionDirectory,
  settingsReporter?: ISettingsReporter,
  commandSurfaceLocality?: TCommandSurfaceLocality,
  appMessages?: IAppMessageOptions,
  textAttachmentsEnabled = false,
): void {
  if (handleUsageQueryMessage(session, deliver, msg, reporters)) {
    return;
  }
  if (isSessionDirectoryMessage(msg)) {
    handleSessionDirectoryMessage(deliver, msg, sessionDirectory);
    return;
  }
  if (isSettingsMessage(msg)) {
    handleSettingsMessage(session, deliver, msg, settingsReporter, commandSurfaceLocality);
    return;
  }
  if (isSessionRenameMessage(msg)) {
    handleSessionRenameMessage(deliver, msg, sessionDirectory);
    return;
  }
  if (isSessionDeleteMessage(msg)) {
    handleSessionDeleteMessage(deliver, msg, sessionDirectory);
    return;
  }
  if (isSessionControlMessage(msg)) {
    handleSessionControlMessage(
      session,
      deliver,
      msg,
      driverId,
      surface,
      commandSurfaceLocality,
      textAttachmentsEnabled,
    );
    return;
  }
  if (isLoopControlMessage(msg)) {
    handleLoopControlMessage(session, deliver, msg);
    return;
  }
  if (isSessionQueryMessage(msg)) {
    handleSessionQueryMessage(session, deliver, msg);
    return;
  }
  if (isProjectReadMessage(msg)) {
    handleProjectReadMessage(session, deliver, msg);
    return;
  }
  if (isAppToolMessage(msg)) {
    handleAppToolMessage(session, deliver, msg, driverId, appMessages);
    return;
  }
  if (isAppViewMessage(msg)) {
    handleAppViewMessage(session, deliver, msg, appMessages);
    return;
  }
  if (isBackgroundQueryMessage(msg)) {
    handleBackgroundQueryMessage(session, deliver, msg);
    return;
  }
  if (isBackgroundControlMessage(msg)) {
    handleBackgroundControlMessage(session, deliver, msg);
    return;
  }
  if (isPromptResponseMessage(msg)) {
    handlePromptResponseMessage(session, msg, driverId);
    return;
  }
  const unknownType = (msg as { type: string }).type;
  deliver({ type: 'protocol_error', message: `Unknown message type: ${unknownType}` });
}

function isSessionControlMessage(
  msg: TClientMessage,
): msg is Extract<TClientMessage, { type: 'submit' | 'command' | 'abort' | 'cancel-queue' }> {
  return (
    msg.type === 'submit' ||
    msg.type === 'command' ||
    msg.type === 'abort' ||
    msg.type === 'cancel-queue'
  );
}

function isBackgroundQueryMessage(
  msg: TClientMessage,
): msg is Extract<
  TClientMessage,
  | { type: 'get-background-tasks' | 'get-background-task' | 'read-background-task-log' }
  | { type: 'get-background-job-groups' | 'get-background-job-group' | 'wait-background-job-group' }
> {
  return (
    msg.type === 'get-background-tasks' ||
    msg.type === 'get-background-task' ||
    msg.type === 'read-background-task-log' ||
    msg.type === 'get-background-job-groups' ||
    msg.type === 'get-background-job-group' ||
    msg.type === 'wait-background-job-group'
  );
}

function isBackgroundControlMessage(
  msg: TClientMessage,
): msg is Extract<
  TClientMessage,
  { type: 'cancel-background-task' | 'close-background-task' | 'send-background-task' }
> {
  return (
    msg.type === 'cancel-background-task' ||
    msg.type === 'close-background-task' ||
    msg.type === 'send-background-task'
  );
}

function isPromptResponseMessage(
  msg: TClientMessage,
): msg is Extract<TClientMessage, { type: 'permission-response' | 'ask-response' }> {
  return msg.type === 'permission-response' || msg.type === 'ask-response';
}

/**
 * A driving client answered a pending prompt by id. `resolvePermission`/`resolveAsk` are
 * idempotent — a stale id (already answered by another surface, or drained) is a safe no-op, so no
 * acknowledgement is needed; the resulting `prompt_resolved` server event is the shared signal.
 */
function handlePromptResponseMessage(
  session: IProtocolSession,
  msg: Extract<TClientMessage, { type: 'permission-response' | 'ask-response' }>,
  driverId?: TDriverId,
): void {
  // Record the SERVER-ASSIGNED answering driver (not client-sent) on `prompt_resolved`.
  if (msg.type === 'permission-response') {
    session.resolvePermission(msg.id, msg.result, driverId);
  } else {
    session.resolveAsk(msg.id, msg.response, driverId);
  }
}

function handleSessionControlMessage(
  session: IProtocolSession,
  deliver: TOutboundDeliver,
  msg: Extract<TClientMessage, { type: 'submit' | 'command' | 'abort' | 'cancel-queue' }>,
  driverId?: TDriverId,
  surface?: TUsageSurface,
  commandSurfaceLocality?: TCommandSurfaceLocality,
  textAttachmentsEnabled = false,
): void {
  if (msg.type === 'submit') {
    // A TYPE check, not a falsy one: `{}`, `[]`, `42` and `true` are truthy
    // and would pass `!msg.prompt`. It matters more here than at the other payload
    // fields because the value does not stop at this session — it is re-emitted as `user_message` to
    // EVERY attached client inside a frame whose `content` is declared `string`.
    if (
      typeof msg.prompt !== 'string' ||
      (msg.prompt.length === 0 && msg.textAttachments === undefined)
    ) {
      deliver({ type: 'protocol_error', message: 'prompt must be a non-empty string' });
      return;
    }
    if (
      (msg.sessionId !== undefined || msg.textAttachments !== undefined) &&
      (typeof msg.sessionId !== 'string' || msg.sessionId !== session.getStatusSnapshot().sessionId)
    ) {
      deliver({
        type: 'protocol_error',
        message: 'The active chat changed. Send the message in the intended chat.',
      });
      return;
    }
    let textAttachments;
    if (msg.textAttachments !== undefined) {
      if (!textAttachmentsEnabled) {
        deliver({ type: 'protocol_error', message: 'This chat does not accept file uploads.' });
        return;
      }
      try {
        textAttachments = readTextAttachments(msg.textAttachments);
      } catch (error) {
        deliver({
          type: 'protocol_error',
          message: error instanceof Error ? error.message : 'Invalid text attachment.',
        });
        return;
      }
    }
    let displayInput;
    if (textAttachments !== undefined) {
      const fileList = `Attached files: ${textAttachments.map((file) => file.name).join(', ')}`;
      displayInput = msg.prompt.trim() ? `${msg.prompt}\n\n${fileList}` : fileList;
    }
    // Attribute this remote turn to the SERVER-ASSIGNED driver id (never a client-sent one).
    const submitOptions = {
      ...(driverId ? { driverId } : {}),
      ...(surface ? { surface } : {}),
      ...(textAttachments !== undefined && { textAttachments }),
    };
    session
      .submit(
        msg.prompt,
        displayInput,
        undefined,
        Object.keys(submitOptions).length > 0 ? submitOptions : undefined,
      )
      .then(
        // A prompt submitted during a turn resolves once it is queued. A `get-pending` sent
        // beside the `submit` would be answered before that, so the queue is reported from here.
        () => deliver(pendingFrame(session)),
        (error: Error) => deliver({ type: 'protocol_error', message: error.message }),
      );
  } else if (msg.type === 'command') {
    const request = msg.requestId !== undefined ? { requestId: msg.requestId } : {};
    if (!msg.name) {
      deliver({ type: 'protocol_error', message: 'name is required', ...request });
      return;
    }
    if (msg.sessionId !== undefined && msg.sessionId !== session.getStatusSnapshot().sessionId) {
      deliver({
        type: 'command_result',
        name: msg.name,
        message: 'The active chat changed. Apply this choice in the intended chat.',
        success: false,
        ...request,
      });
      return;
    }
    // A transport-origin command is tagged `'remote'` (optional policy, allow-by-default).
    // The SERVER-ASSIGNED driver id is the command origin — intents route back here.
    session
      .executeCommand(msg.name, msg.args ?? '', 'remote', driverId, commandSurfaceLocality)
      .then(
        (result) => {
          deliver({
            type: 'command_result',
            name: msg.name,
            message: result?.message ?? `Unknown command: ${msg.name}`,
            success: result?.success ?? false,
            data: result?.data,
            ...request,
          });
        },
        (error: Error) => {
          deliver({ type: 'protocol_error', message: error.message, ...request });
        },
      );
  } else if (
    msg.sessionId !== undefined &&
    msg.sessionId !== session.getStatusSnapshot().sessionId
  ) {
    deliver({
      type: 'protocol_error',
      message: 'The active chat changed. Try in the intended chat.',
    });
  } else if (msg.type === 'abort') {
    session.abort();
  } else {
    const hasFiles = session.getPendingHasTextAttachments?.() === true;
    const scoped =
      msg.sessionId !== undefined ||
      msg.pendingRevision !== undefined ||
      (textAttachmentsEnabled && hasFiles);
    if (
      (scoped &&
        (typeof msg.sessionId !== 'string' ||
          typeof msg.pendingRevision !== 'string' ||
          msg.pendingRevision !== session.getPendingQueueRevision?.())) ||
      (msg.edit && (session.getPendingCount() !== 1 || hasFiles))
    ) {
      deliver({
        type: 'protocol_error',
        message: 'The queued messages changed. Check the queue and try again.',
      });
      deliver(pendingFrame(session));
      return;
    }
    session.cancelQueue();
  }
}
