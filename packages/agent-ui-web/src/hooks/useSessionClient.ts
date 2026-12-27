/**
 * The transport-neutral session reducer for the GUI presentation layer. Reconstructs conversation
 * state from the wire `TServerMessage` stream, independent of HOW the bytes arrive (a `TMakeSessionClient`
 * factory over `{onMessage, onStatusChange}`). The core is **generic over its status type** (default
 * `TConnectionStatus`) so a surface with extra connection states (e.g. the browser WebRTC surface) can widen it
 * WITHOUT this core depending on that surface's types — keeping the dependency direction acyclic.
 */

import { isObserverMessageType } from '@robota-sdk/agent-transport';
import { useState, useEffect, useRef, useCallback } from 'react';

import { excludedCommandMessage, isExcludedCommand } from './excluded-commands.js';
import {
  applyPromptEvent,
  askResponse,
  permissionResponse,
  type TPendingPrompt,
} from './prompt-state.js';
import {
  describeUiIntentForGui,
  guiScreenForUiIntent,
  uiIntentCommandName,
} from './ui-intent-state.js';
import { createWsSessionClient } from '../client/ws-session-client.js';
import { SERVER_MESSAGE_HANDLING } from './server-message-handling.js';
import { useAgentSwitcherState } from './use-agent-switcher-state.js';
import { useAppViewRequests } from './use-app-view-requests.js';
import { useExecutionDetailState } from './use-execution-detail.js';
import { useModelListState } from './use-model-list.js';
import { usePersonalUsageState } from './use-personal-usage.js';
import { useProjectPanelState } from './use-project-panel.js';
import { useSchedulesState } from './use-schedules-state.js';
import { useSessionDirectoryState } from './use-session-directory.js';
import { useSettingsState } from './use-settings-state.js';

import type {
  IActiveTool,
  IChangedFileSummary,
  IQueuedPrompt,
  ISessionClientHandle,
  ISessionNotice,
  IWsSessionState,
  TCommandCatalog,
  TConversationEntry,
  TMakeSessionClient,
  TSessionStatus,
} from './session-client-types.js';
import type { TConnectionStatus, TClientMessage } from '../client/ws-session-client.js';
import type { TActionResponse } from '@robota-sdk/agent-interface/transport';
import type {
  IHistoryDisplaySegment,
  IToolState,
  TDriverId,
  TPermissionResultValue,
} from '@robota-sdk/agent-interface/session';
import type { IExecutionWorkspaceSnapshot } from '@robota-sdk/agent-interface/execution';
import type { TServerMessage, TSessionSurfaceRole } from '@robota-sdk/agent-transport';
import type { ISessionBindingAccess } from './use-session-directory.js';

export type {
  IActiveTool,
  IChangedFileSummary,
  IChangedFilesEntry,
  ICommandOutputEntry,
  IConversationMessage,
  IToolGroupEntry,
  IQueuedPrompt,
  ISessionClientHandle,
  ISessionNotice,
  IWsSessionState,
  TConversationEntry,
  TMakeSessionClient,
} from './session-client-types.js';

let msgCounter = 0;
function nextId(): string {
  return `msg_${++msgCounter}_${Date.now()}`;
}

let silentCommandRequestCounter = 0;
function nextSilentCommandRequestId(): string {
  silentCommandRequestCounter += 1;
  return `silent_command_${silentCommandRequestCounter}_${Date.now()}`;
}

/**
 * A finished turn's text and tool calls, in the order they actually happened — a running
 * turn accumulates these alongside (not instead of) the legacy `streamingText`/`activeTools` live
 * view, and `finishTurn` flushes them as SEPARATE conversation entries in order, instead of one
 * tools-block followed by one merged text block. Consecutive tool calls with no text between them
 * collapse into one `tools` segment (one expandable group), matching the TUI's own transcript order.
 */
interface ITurnTextSegment {
  readonly type: 'text';
  readonly id: string;
  readonly text: string;
}
interface ITurnToolsSegment {
  readonly type: 'tools';
  readonly id: string;
  readonly tools: readonly IActiveTool[];
}
type TTurnSegment = ITurnTextSegment | ITurnToolsSegment;

function appendTextDeltaToSegments(segments: TTurnSegment[], delta: string): TTurnSegment[] {
  const last = segments[segments.length - 1];
  if (last && last.type === 'text') {
    return [...segments.slice(0, -1), { ...last, text: last.text + delta }];
  }
  return [...segments, { type: 'text', id: nextId(), text: delta }];
}

function pushToolStartSegment(segments: TTurnSegment[], tool: IActiveTool): TTurnSegment[] {
  const last = segments[segments.length - 1];
  if (last && last.type === 'tools') {
    return [...segments.slice(0, -1), { ...last, tools: [...last.tools, tool] }];
  }
  return [...segments, { type: 'tools', id: nextId(), tools: [tool] }];
}

/**
 * Attribute a `tool_end` to its call by executionId first — two same-named parallel calls
 * can finish out of start order, and matching by name+running alone would close whichever running
 * call of that name is found first, not the one that actually finished. Falls back to name+running
 * only when the event carries no executionId (legacy fixtures / hosts that predate it).
 */
function findRunningToolIndex(
  tools: readonly IActiveTool[],
  state: { toolName: string; executionId?: string },
): number {
  return state.executionId !== undefined
    ? tools.findIndex((t) => t.executionId === state.executionId && t.status === 'running')
    : tools.findIndex((t) => t.name === state.toolName && t.status === 'running');
}

/**
 * The fields an `IToolState` contributes to a FRESH `IActiveTool` — shared by live `tool_start` (which
 * adds `status: 'running'` itself) and history replay (which merges `toolEndFields` on top, since a
 * replayed call is always already finished). Factored out so the two paths cannot drift on what a
 * tool row's identity fields are.
 */
function baseActiveToolFrom(state: IToolState): Omit<IActiveTool, 'status'> {
  return {
    id: nextId(),
    name: state.toolName,
    input: state.firstArg,
    ...(state.executionId ? { executionId: state.executionId } : {}),
    ...(state.displayPath ? { displayPath: state.displayPath } : {}),
    ...(state.commandName ? { commandName: state.commandName } : {}),
    ...(state.internal ? { internal: true } : {}),
  };
}

/** The fields a `tool_end` state contributes to the matched `IActiveTool`. */
function toolEndFields(
  state: IToolState,
): Pick<
  IActiveTool,
  'status' | 'result' | 'diffLines' | 'diffFile' | 'toolResultData' | 'toolResultParts' | 'appView'
> {
  return {
    // A tool that finished with an error result renders failed (ToolCard/ToolGroup key off
    // `status === 'error'`) — `isRunning` alone cannot tell success from failure.
    status: state.isRunning
      ? 'running'
      : state.result === 'error' || state.result === 'denied'
        ? 'error'
        : 'done',
    result: state.result,
    ...(state.diffLines ? { diffLines: state.diffLines } : {}),
    ...(state.diffFile ? { diffFile: state.diffFile } : {}),
    ...(state.toolResultData !== undefined ? { toolResultData: state.toolResultData } : {}),
    ...(state.toolResultParts ? { toolResultParts: state.toolResultParts } : {}),
    ...(state.appView ? { appView: state.appView } : {}),
  };
}

/** Apply a `tool_end` to the ONE matching running tool across a turn's segments (never all of them). */
function applyToolEndToSegments(segments: TTurnSegment[], state: IToolState): TTurnSegment[] {
  let matched = false;
  return segments.map((segment) => {
    if (matched || segment.type !== 'tools') return segment;
    const idx = findRunningToolIndex(segment.tools, state);
    if (idx === -1) return segment;
    matched = true;
    const tools = [...segment.tools];
    tools[idx] = { ...tools[idx]!, ...toolEndFields(state) };
    return { ...segment, tools };
  });
}

/**
 * The files an Edit/Write call touched during the turn, aggregated by path — the "Changed
 * files" row's data. `diffLines` keeps the LATEST edit's diff (what a click on the file opens); the
 * +/- counts sum every edit to that path within the turn.
 */
function collectChangedFiles(segments: readonly TTurnSegment[]): IChangedFileSummary[] {
  const byPath = new Map<string, IChangedFileSummary>();
  for (const segment of segments) {
    if (segment.type !== 'tools') continue;
    for (const tool of segment.tools) {
      if (!tool.diffFile || !tool.diffLines || tool.diffLines.length === 0) continue;
      const added = tool.diffLines.filter((line) => line.type === 'add').length;
      const removed = tool.diffLines.filter((line) => line.type === 'remove').length;
      const existing = byPath.get(tool.diffFile);
      byPath.set(tool.diffFile, {
        path: tool.diffFile,
        added: (existing?.added ?? 0) + added,
        removed: (existing?.removed ?? 0) + removed,
        diffLines: tool.diffLines,
      });
    }
  }
  return [...byPath.values()];
}

/** A replayed call's `IActiveTool`: `baseActiveToolFrom`'s identity fields plus `tool_end`'s result
 * fields — a replayed call is always already finished, so `toolEndFields` always yields `status`
 * `'done'`/`'error'`, never `'running'`. */
function activeToolFromHistoricalState(state: IToolState): IActiveTool {
  return { ...baseActiveToolFrom(state), ...toolEndFields(state) };
}

/**
 * Turns the server's chronological `IHistoryDisplaySegment[]` (a reload/reconnect/resume
 * replay) into the SAME `TConversationEntry[]` shape a live turn's `finishTurn` produces — reusing its
 * exact segment-accumulation and "Changed files" logic, so the two paths cannot draw the turn/grouping
 * boundary differently. A `'text', role: 'user'` segment is both its own entry AND the turn boundary:
 * everything accumulated since the previous one (the assistant's reply, its tool calls in between, and
 * one "Changed files" row when any of those touched a file) flushes immediately before it.
 */
function buildConversationEntriesFromDisplaySegments(
  displaySegments: readonly IHistoryDisplaySegment[],
): TConversationEntry[] {
  const entries: TConversationEntry[] = [];
  let turnSegments: TTurnSegment[] = [];

  const flushTurn = (): void => {
    for (const segment of turnSegments) {
      entries.push(
        segment.type === 'tools'
          ? { id: segment.id, role: 'tools', tools: segment.tools }
          : { id: segment.id, role: 'assistant', content: segment.text },
      );
    }
    const changedFiles = collectChangedFiles(turnSegments);
    if (changedFiles.length > 0) {
      entries.push({ id: nextId(), role: 'changed-files', files: changedFiles });
    }
    turnSegments = [];
  };

  for (const segment of displaySegments) {
    if (segment.type === 'text' && segment.role === 'user') {
      flushTurn();
      entries.push({ id: nextId(), role: 'user', content: segment.content });
    } else if (segment.type === 'text') {
      turnSegments = appendTextDeltaToSegments(turnSegments, segment.content);
    } else {
      turnSegments = pushToolStartSegment(
        turnSegments,
        activeToolFromHistoricalState(segment.tool),
      );
    }
  }
  flushTurn();

  return entries;
}

interface ISessionClientOptions {
  /** Independent panels own their selection and never consume or write the shared restore key. */
  readonly restoreSession?: boolean;
  readonly hosted?: boolean;
}

const HOSTED_SESSION_TIMEOUT_MS = 15_000;

interface IHostedTranscriptRead {
  turnRevision: number;
  requestedRevision: number | undefined;
  awaitingExecution: boolean;
  refreshAfterTurn: boolean;
}

function initialHostedTranscriptRead(): IHostedTranscriptRead {
  return { turnRevision: 0, requestedRevision: undefined, awaitingExecution: false, refreshAfterTurn: false };
}

export function useSessionClient<TStatus extends string = TConnectionStatus>(
  makeClient: TMakeSessionClient<TStatus>,
  { restoreSession = true, hosted = false }: ISessionClientOptions = {},
): IWsSessionState<TStatus> & ISessionBindingAccess & { connectionEpoch: number } {
  const [status, setStatus] = useState<TStatus>('disconnected' as TStatus);
  const [connectionEpoch, setConnectionEpoch] = useState(0);
  const [sessionReady, setSessionReady] = useState(false);
  const [openingChat, setOpeningChat] = useState(false);
  const [transcriptReady, setTranscriptReady] = useState(false);
  const [bindingTimedOut, setBindingTimedOut] = useState(false);
  const sessionReadyRef = useRef(false);
  const noteSessionReady = useCallback((ready: boolean): void => {
    sessionReadyRef.current = ready;
    setSessionReady(ready);
    if (ready) setOpeningChat(false);
    else setTranscriptReady(false);
  }, []);
  useEffect(() => {
    if (!hosted || status !== 'connected' || sessionReady) return;
    const timer = setTimeout(() => setBindingTimedOut(true), HOSTED_SESSION_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [hosted, sessionReady, status]);
  // The app-view requests read this to refuse at once when no connection exists to answer them.
  const statusRef = useRef<TStatus>('disconnected' as TStatus);
  // The role the host gave this connection; null until it answers and again once the connection drops.
  const [role, setRole] = useState<TSessionSurfaceRole | null>(null);
  const roleRef = useRef<TSessionSurfaceRole | null>(null);
  const isObserving = useCallback((): boolean => roleRef.current === 'observe', []);
  const [messages, setMessages] = useState<TConversationEntry[]>([]);
  const [activeTools, setActiveTools] = useState<IActiveTool[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [isThinking, setIsThinking] = useState(false);
  const [executionWorkspace, setExecutionWorkspace] = useState<IExecutionWorkspaceSnapshot | null>(
    null,
  );
  const [pendingPrompts, setPendingPrompts] = useState<readonly TPendingPrompt[]>([]);
  const [queuedPrompt, setQueuedPrompt] = useState<IQueuedPrompt | null>(null);
  const [sessionName, setSessionName] = useState<string | null>(null);
  const [sessionNotices, setSessionNotices] = useState<readonly ISessionNotice[]>([]);
  const [commandCatalog, setCommandCatalog] = useState<TCommandCatalog | null>(null);
  // `send` (below) reads this on every `command` message to catch an excluded command —
  // a ref (not the state above) so `send`'s identity never changes as the catalog arrives or is
  // refreshed, matching every other value a stable callback in this file reads this way.
  const commandCatalogRef = useRef<TCommandCatalog | null>(null);
  const [sessionStatus, setSessionStatus] = useState<TSessionStatus | null>(null);
  // Learned from the first frame the server sends this connection, so its own messages and
  // prompts never carry a "from" label — only ANOTHER driver's do.
  const [ownDriverId, setOwnDriverId] = useState<TDriverId | null>(null);
  // `/help` opens the GUI's own Help sheet — it never reaches the session (`send` below
  // catches it), so there is no round trip and no stale terminal-style text dump to replace.
  const [helpOpen, setHelpOpen] = useState(false);
  const openHelp = useCallback((): void => setHelpOpen(true), []);
  const closeHelp = useCallback((): void => setHelpOpen(false), []);

  const clientRef = useRef<ISessionClientHandle | null>(null);
  const streamingTextRef = useRef('');
  // The tools of the running turn, mirrored so the turn's end can keep them in the conversation.
  const activeToolsRef = useRef<IActiveTool[]>([]);
  // The running turn's text/tools in the order they happened — see `TTurnSegment` above.
  const turnSegmentsRef = useRef<TTurnSegment[]>([]);
  // True from the first frame of a turn until it ends. A transcript snapshot taken mid-turn can
  // already hold the turn's own rows, which the turn then appends again when it finishes.
  const turnOpenRef = useRef(false);
  const hostedTranscriptRef = useRef(initialHostedTranscriptRead());
  // A rewritten history arrived mid-turn: the transcript is re-read once the turn has ended.
  const rewrittenReadPendingRef = useRef(false);
  // A screen this surface's command asked for: it answers the command in place of the command's own
  // reply — with the "not available" line (`text`), or with nothing when the screen opened (null).
  const pendingIntentRef = useRef<{ name: string; text: string | null } | null>(null);
  // The latest `session_status`, read (not `sessionStatus` state) when a `model_unavailable` notice
  // is created, so the model it names is a snapshot from that moment — never the live status, which
  // `case 'error'` itself just asked the host to refresh and which the person may since have changed.
  const sessionStatusRef = useRef<TSessionStatus | null>(null);
  const updateActiveTools = useCallback(
    (next: (previous: IActiveTool[]) => IActiveTool[]): void => {
      activeToolsRef.current = next(activeToolsRef.current);
      setActiveTools(activeToolsRef.current);
    },
    [],
  );
  const appendEntry = useCallback((entry: TConversationEntry): void => {
    setMessages((previous) => [...previous, entry]);
  }, []);
  /**
   * End the running turn: its text and tool calls stay in the conversation as SEPARATE entries, in
   * the order they happened — not one tools-block grouped ahead of a single merged reply.
   */
  const finishTurn = useCallback(
    (toolStatus: (tool: IActiveTool) => IActiveTool['status']): void => {
      const segments = turnSegmentsRef.current;
      turnOpenRef.current = false;
      turnSegmentsRef.current = [];
      streamingTextRef.current = '';
      setStreamingText('');
      setIsThinking(false);
      updateActiveTools(() => []);
      for (const segment of segments) {
        if (segment.type === 'tools') {
          appendEntry({
            id: segment.id,
            role: 'tools',
            tools: segment.tools.map((tool) => ({ ...tool, status: toolStatus(tool) })),
          });
        } else {
          appendEntry({ id: segment.id, role: 'assistant', content: segment.text });
        }
      }
      // A turn that changed files ends with one compact summary row, after everything else.
      const changedFiles = collectChangedFiles(segments);
      if (changedFiles.length > 0) {
        appendEntry({ id: nextId(), role: 'changed-files', files: changedFiles });
      }
    },
    [appendEntry, updateActiveTools],
  );
  // Commands this surface sent whose result has not come back — a screen request pairs with one.
  const commandsInFlightRef = useRef(0);
  // The `requestId`s of commands sent via `sendCommandSilently`, still awaiting
  // their `command_result`. The wire already correlates a command with its reply by `requestId` (see
  // `TClientMessage`'s `command` / `TServerMessage`'s `command_result` in `@robota-sdk/agent-transport`)
  // — a plain `send` command and a `sendCommandSilently` command can be outstanding at once, and only
  // this correlation (not send order, which a slow host or a race can violate) reliably tells which
  // in-flight command a given reply answers. A `command_result` with no `requestId` (an older host, or
  // a typed command, which never sets one) always shows its card — silence is opt-in per request, never
  // the default, so a reply this surface cannot identify is never hidden.
  const silentCommandRequestIdsRef = useRef(new Set<string>());
  // Session changes this surface asked for; a refusal answers one of them, not a command.
  const sessionChangesInFlightRef = useRef(0);
  // Their request ids, for this connection: a refusal names the request it answers. A switch
  // answers with no id, so an id that succeeded stays here until the connection is replaced.
  const sessionChangeRequestIdsRef = useRef(new Set<string>());
  const hostedSelectionRef = useRef<{
    readonly requestId: string;
    readonly previousId?: string;
    readonly expectedId?: string;
  } | null>(null);
  const hostedDeletionRef = useRef<{
    readonly requestId: string;
    readonly sessionId: string;
    destinationId?: string;
  } | null>(null);
  const expectedHostedStatusIdRef = useRef<string | undefined>(undefined);
  const maySelectSession = useCallback(
    (): boolean =>
      !hosted ||
      (hostedDeletionRef.current === null &&
        hostedSelectionRef.current === null &&
        expectedHostedStatusIdRef.current === undefined),
    [hosted],
  );
  const [executionDetailInput, setExecutionDetailInput] = useState<{
    taskId: string;
    status: 'pending' | 'sent' | 'failed';
  }>();
  const executionDetailInputRef = useRef<string | null>(null);
  const send = useCallback(
    (msg: TClientMessage, selecting = false): void => {
      if (hosted && !sessionReadyRef.current && !selecting && msg.type !== 'list-sessions') return;
      // A frame an observer may not send never leaves, so nothing may start waiting for its reply.
      // The surface's own answers (`/help`, an excluded command) still run below.
      const refused = isObserving() && !isObserverMessageType(msg.type);
      if (msg.type === 'send-background-task') {
        if (refused || executionDetailInputRef.current !== null) return;
        executionDetailInputRef.current = msg.taskId;
        setExecutionDetailInput({ taskId: msg.taskId, status: 'pending' });
      }
      if (msg.type === 'command') {
        // `/help` is the GUI's own Help sheet — never sent to the session.
        if (msg.name === 'help') {
          setHelpOpen(true);
          return;
        }
        // A command the GUI leaves out on purpose is caught here, before the session ever
        // sees it — its own plain sentence answers in place of the session's refusal, exactly like a
        // typed command's own result would (same entry shape, same place in the conversation). The
        // catalog entry (when known) carries `runner`/`surfaces`, so a client-only command excluded
        // only by declaration — not yet given its own curated name below — is still caught here, not
        // just filtered from the `/` menu (`command-menu.ts` checks the same way, catalog in hand).
        const catalogEntry = commandCatalogRef.current?.commands.find((c) => c.name === msg.name);
        if (isExcludedCommand(catalogEntry ?? { name: msg.name })) {
          appendEntry({
            id: nextId(),
            role: 'command',
            name: msg.name,
            content: excludedCommandMessage(msg.name),
            tone: 'info',
          });
          return;
        }
        if (refused) return;
        commandsInFlightRef.current += 1;
      }
      if (refused) return;
      if (
        hosted &&
        msg.type === 'delete-session' &&
        msg.sessionId === sessionStatusRef.current?.sessionId
      ) {
        // Until this delete answers, a switch event belongs to the delete rather than a new chat.
        hostedDeletionRef.current = { requestId: msg.requestId, sessionId: msg.sessionId };
        setOpeningChat(true);
        noteSessionReady(false);
      }
      if (msg.type === 'switch-session' || msg.type === 'new-session') {
        if (hosted) {
          if (!maySelectSession() || msg.requestId === undefined) return;
          const previousId = sessionReadyRef.current ? sessionStatusRef.current?.sessionId : undefined;
          hostedSelectionRef.current = {
            requestId: msg.requestId,
            ...(previousId !== undefined && { previousId }),
            ...(msg.type === 'switch-session' && { expectedId: msg.sessionId }),
          };
          if (previousId !== undefined) setOpeningChat(true);
          noteSessionReady(false);
          sessionChangesInFlightRef.current += 1;
          sessionChangeRequestIdsRef.current.add(msg.requestId);
          clientRef.current?.send({ ...msg, requestId: msg.requestId, acknowledge: true });
          return;
        }
        sessionChangesInFlightRef.current += 1;
        if (msg.requestId !== undefined) sessionChangeRequestIdsRef.current.add(msg.requestId);
      }
      clientRef.current?.send(msg);
    },
    [appendEntry, hosted, isObserving, maySelectSession, noteSessionReady],
  );
  const sendSelection = useCallback((msg: TClientMessage): void => send(msg, true), [send]);
  /** One session change this surface asked for has been answered. */
  const settleSessionChange = useCallback((requestId?: string): void => {
    sessionChangesInFlightRef.current = Math.max(0, sessionChangesInFlightRef.current - 1);
    if (requestId !== undefined) sessionChangeRequestIdsRef.current.delete(requestId);
  }, []);
  /**
   * Run a command the same way `send` does, but flag it as controls-triggered —
   * the model/mode/effort pop-up menus use this instead of `send` directly, so their change is
   * confirmed by the control's own label (via the `get-status` refresh `command_result` already
   * triggers) rather than a conversation card. A typed `/command` still goes through plain `send`
   * (and so never carries a `requestId`, keeping it outside this mechanism entirely). The `requestId`
   * is generated here, not read back off `msg`, because `send`'s parameter type is the public
   * `TClientMessage` — giving `command` a `requestId` there would let ANY caller of `send` opt a typed
   * command into silence, which is exactly what this must not allow.
   *
   * `send` also intercepts `help` and an excluded command before either reaches the wire —
   * for `help` that opens the sheet regardless of how it was asked for, but an excluded command's
   * interception adds a VISIBLE info card, defeating the silence this function promises. Every current
   * caller (model/mode/effort) names neither, so this is dormant, not exercised — a future caller must
   * not pass one of those two through here.
   */
  const sendCommandSilently = useCallback(
    (name: string, args?: string, sessionId?: string): void => {
      if (hosted && !sessionReadyRef.current) return;
      const requestId = nextSilentCommandRequestId();
      silentCommandRequestIdsRef.current.add(requestId);
      send({
        type: 'command',
        name,
        requestId,
        ...(args ? { args } : {}),
        ...(sessionId !== undefined && { sessionId }),
      });
    },
    [hosted, send],
  );
  const { handleUsageMessage, ...personalUsageState } = usePersonalUsageState(send);
  const {
    handleExecutionDetailMessage,
    handleExecutionWorkspace,
    closeExecutionDetail,
    ...executionDetailState
  } = useExecutionDetailState(send);
  const { handleModelListMessage, ...modelListState } = useModelListState(send);
  const { handleProjectMessage, ...projectPanelState } = useProjectPanelState(send);
  const isConnected = useCallback(
    (): boolean => statusRef.current === 'connected' && (!hosted || sessionReadyRef.current),
    [hosted],
  );
  const { handleAppViewMessage, rejectPendingAppRequests, readAppView, callAppTool } =
    useAppViewRequests(send, isConnected, isObserving);
  const {
    handleSessionsMessage,
    canListSessions,
    markCurrent,
    armRestore,
    clearBinding,
    confirmHostedSession,
    refuseSelection,
    ...sessionDirectoryState
  } = useSessionDirectoryState(
    send,
    isObserving,
    restoreSession,
    hosted,
    sendSelection,
    maySelectSession,
  );
  const { requestSessions, setSessionSidebarOpen } = sessionDirectoryState;
  // An already open question predates this driver's subscription. Read it only on its own binding.
  const bound = !hosted && role === 'drive' && !sessionDirectoryState.sessionsError
    ? sessionDirectoryState.sessionListing?.sessions.find(
        (row) => row.id === sessionDirectoryState.boundSessionId,
      )
    : undefined;
  const waitingHere = bound?.live && bound.activity === 'needs-input' ? bound.id : undefined;
  useEffect(() => {
    if (waitingHere !== undefined) send({ type: 'get-prompts' });
  }, [waitingHere, send]);

  const recheckHostedBinding = useCallback(
    (sessionId: string): void => {
      expectedHostedStatusIdRef.current = sessionId;
      clearBinding();
      requestSessions();
    },
    [clearBinding, requestSessions],
  );
  const { handleSettingsMessage, openSettings, refreshSettings, ...settingsState } =
    useSettingsState(send);
  // Read inside `handleMessage` via a ref, never `settingsState.settingsOpen` directly —
  // that reactive value would have to sit in `handleMessage`'s own dependency array, which sits in
  // the connection effect's dependency array below: opening/closing Settings would give
  // `handleMessage` a new identity each time, tearing down and reopening the WebSocket underneath it.
  const settingsOpenRef = useRef(false);
  settingsOpenRef.current = settingsState.settingsOpen;
  const {
    handleAgentDefinitionsMessage,
    resolveSwitchResult,
    openAgentSwitcher,
    ...agentSwitcherState
  } = useAgentSwitcherState(send);
  const { handleSchedulesMessage, requestSchedules, ...schedulesState } = useSchedulesState(send);

  const clearCompactionNotices = useCallback((): void => {
    setSessionNotices((previous) =>
      previous.filter((notice) => notice.kind !== 'context-compacted'),
    );
  }, []);

  const requestTranscript = useCallback((): void => {
    if (hosted) {
      const read = hostedTranscriptRef.current;
      if (read.requestedRevision !== undefined) return;
      read.requestedRevision = read.turnRevision;
    }
    send({ type: 'get-messages' });
  }, [hosted, send]);

  // The transcript a rewritten history owes this surface, once no turn is running.
  const readRewrittenTranscript = useCallback((): void => {
    if (!rewrittenReadPendingRef.current) return;
    rewrittenReadPendingRef.current = false;
    requestTranscript();
  }, [requestTranscript]);

  const finishHostedTranscript = useCallback((): void => {
    if (!hosted) return;
    const read = hostedTranscriptRef.current;
    read.turnRevision += 1;
    if (!read.awaitingExecution && !read.refreshAfterTurn) return;
    read.refreshAfterTurn = false;
    requestTranscript();
  }, [hosted, requestTranscript]);

  const clearSessionActivity = useCallback((): void => {
    turnOpenRef.current = false;
    rewrittenReadPendingRef.current = false;
    hostedTranscriptRef.current = initialHostedTranscriptRead();
    streamingTextRef.current = '';
    turnSegmentsRef.current = [];
    setStreamingText('');
    setIsThinking(false);
    updateActiveTools(() => []);
    setPendingPrompts([]);
    setQueuedPrompt(null);
    setExecutionWorkspace(null);
    closeExecutionDetail();
    clearCompactionNotices();
  }, [clearCompactionNotices, closeExecutionDetail, updateActiveTools]);

  const handleMessage = useCallback(
    (msg: TServerMessage): void => {
      // Touching the exhaustive registry here keeps every decoded variant tied to an
      // explicit GUI ownership decision, including variants intentionally handled by focused views.
      void SERVER_MESSAGE_HANDLING[msg.type];
      if (
        hosted &&
        msg.type === 'messages' &&
        msg.driverId !== undefined &&
        statusRef.current === 'connected'
      ) {
        // The authenticated socket identifies its driver before the chat transcript is accepted.
        setOwnDriverId(msg.driverId);
      }
      if (
        hosted &&
        !sessionReadyRef.current &&
        msg.type !== 'surface_role' &&
        msg.type !== 'sessions' &&
        msg.type !== 'sessions_error' &&
        msg.type !== 'session_switched' &&
        msg.type !== 'session_change_succeeded' &&
        msg.type !== 'session_change_failed' &&
        msg.type !== 'session_status' &&
        !(hostedDeletionRef.current !== null &&
          (msg.type === 'session_deleted' || msg.type === 'session_delete_failed'))
      ) return;
      if (handleUsageMessage(msg)) return;
      if (handleExecutionDetailMessage(msg)) return;
      if (handleModelListMessage(msg)) return;
      if (handleProjectMessage(msg)) return;
      // A reply to a request an app view's host made (the view's document, or a tool it called).
      if (handleAppViewMessage(msg)) return;
      if (handleSessionsMessage(msg)) return;
      if (handleSettingsMessage(msg)) return;
      if (handleAgentDefinitionsMessage(msg)) return;
      // Exclusively owns `background_tasks` (the Scheduled group's roster); a
      // schedule write instead rides the generic `command`/`cancel-background-task` messages, so
      // for THOSE types this always returns false — it only refreshes on top of whatever else those
      // types already do below, never in place of it.
      if (handleSchedulesMessage(msg)) return;
      switch (msg.type) {
        case 'surface_role': {
          roleRef.current = msg.role;
          setRole(msg.role);
          if (hosted && !sessionReadyRef.current) sendSelection({ type: 'get-status' });
          break;
        }
        case 'messages': {
          if (hosted) {
            const read = hostedTranscriptRef.current;
            const revision = read.requestedRevision;
            if (revision === undefined) break;
            read.requestedRevision = undefined;
            if (turnOpenRef.current) {
              read.refreshAfterTurn = true;
              break;
            }
            if (revision !== read.turnRevision) {
              requestTranscript();
              break;
            }
          }
          // `display` is the server's projection of this same history into tool rows, diffs and
          // "Changed files" — a reload/reconnect/resume replay renders THAT. Without `display`, as
          // in the frame a WebSocket connection opens with, the transcript is text only.
          const reconstructed: TConversationEntry[] = msg.display
            ? buildConversationEntriesFromDisplaySegments(msg.display)
            : msg.messages.flatMap((m) => {
                if (m.role !== 'user' && m.role !== 'assistant') return [];
                const content = m.content ?? '';
                return [{ id: nextId(), role: m.role as 'user' | 'assistant', content }];
              });
          setMessages(reconstructed);
          if (hosted) setTranscriptReady(true);
          if (msg.driverId) setOwnDriverId(msg.driverId);
          break;
        }
        case 'user_message': {
          if (hosted) hostedTranscriptRef.current.turnRevision += 1;
          turnOpenRef.current = true;
          setMessages((prev) => [
            ...prev,
            {
              id: nextId(),
              role: 'user',
              content: msg.content ?? '',
              ...(msg.driverId ? { author: msg.driverId } : {}),
            },
          ]);
          break;
        }
        case 'text_delta': {
          // The ref is the reply's source of truth, updated as each piece arrives: a `complete` in
          // the same batch reads it before React has run a state updater, and would lose the reply.
          if (hosted && !turnOpenRef.current) hostedTranscriptRef.current.turnRevision += 1;
          turnOpenRef.current = true;
          const next = streamingTextRef.current + msg.delta;
          streamingTextRef.current = next;
          setStreamingText(next);
          // Also track WHERE this text sits relative to the turn's tool calls, for finishTurn.
          turnSegmentsRef.current = appendTextDeltaToSegments(turnSegmentsRef.current, msg.delta);
          break;
        }
        case 'thinking': {
          // Not a turn start: a blocking command (`/compact`) is thinking too, and ends with no turn frame.
          setIsThinking(msg.isThinking);
          break;
        }
        case 'executing': {
          const read = hostedTranscriptRef.current;
          if (!hosted || !read.awaitingExecution) break;
          read.awaitingExecution = false;
          if (msg.executing) {
            read.refreshAfterTurn = true;
            setIsThinking(true);
          }
          break;
        }
        case 'tool_start': {
          const { state } = msg;
          if (hosted && !turnOpenRef.current) hostedTranscriptRef.current.turnRevision += 1;
          turnOpenRef.current = true;
          const tool: IActiveTool = { ...baseActiveToolFrom(state), status: 'running' };
          updateActiveTools((prev) => [...prev, tool]);
          turnSegmentsRef.current = pushToolStartSegment(turnSegmentsRef.current, tool);
          break;
        }
        case 'tool_end': {
          const { state } = msg;
          // Attribute to the ONE matching running call (executionId-first) — never map over
          // every running same-named entry, which would close all of them at once.
          updateActiveTools((prev) => {
            const idx = findRunningToolIndex(prev, state);
            if (idx === -1) return prev;
            const next = [...prev];
            next[idx] = { ...next[idx]!, ...toolEndFields(state) };
            return next;
          });
          turnSegmentsRef.current = applyToolEndToSegments(turnSegmentsRef.current, state);
          break;
        }
        case 'execution_workspace_event': {
          handleExecutionWorkspace(msg.snapshot);
          setExecutionWorkspace(msg.snapshot);
          break;
        }
        // A Stop that did not take effect (e.g. the task/loop had already finished) is
        // worth telling the operator; a success shows itself through the snapshot update above.
        case 'background_task_control_result': {
          if (msg.action === 'send' && executionDetailInputRef.current === msg.taskId) {
            executionDetailInputRef.current = null;
            setExecutionDetailInput({
              taskId: msg.taskId,
              status: msg.success ? 'sent' : 'failed',
            });
          }
          if (!msg.success) {
            setSessionNotices((previous) => [
              ...previous,
              {
                id: nextId(),
                kind: 'background-task-control-failed',
                message:
                  msg.message ??
                  `Could not ${msg.action === 'send' ? 'send to' : 'stop'} ${msg.taskId}.`,
              },
            ]);
          }
          break;
        }
        // The prompt queued behind a running turn — shown above the composer, editable
        // and removable (`cancel-queue`). `pending: null` means nothing waits; the row disappears.
        case 'pending': {
          setQueuedPrompt(
            msg.pending === null
              ? null
              : {
                  text: msg.pending,
                  count: msg.pendingCount ?? 1,
                  ...(msg.pendingHasTextAttachments === true && { hasAttachments: true }),
                  ...(msg.pendingRevision !== undefined && { revision: msg.pendingRevision }),
                },
          );
          break;
        }
        case 'permission_request':
        case 'ask_request':
        case 'prompt_resolved': {
          // The paired owner renders + answers its own prompts (local == remote).
          setPendingPrompts((prev) => applyPromptEvent(prev, msg));
          break;
        }
        case 'ui_intent': {
          // `/resume` asks for the session picker — the sidebar, when the host lists sessions.
          if (guiScreenForUiIntent(msg.event.intent) === 'session-sidebar' && canListSessions()) {
            setSessionSidebarOpen(true);
            requestSessions();
            if (commandsInFlightRef.current > 0) {
              pendingIntentRef.current = {
                name: uiIntentCommandName(msg.event.intent),
                text: null,
              };
            }
            break;
          }
          // `/settings` asks for the Settings screen — always available on this surface.
          if (guiScreenForUiIntent(msg.event.intent) === 'settings') {
            openSettings();
            if (commandsInFlightRef.current > 0) {
              pendingIntentRef.current = {
                name: uiIntentCommandName(msg.event.intent),
                text: null,
              };
            }
            break;
          }
          // `/plugin` asks for the plugin manager — the Settings screen's
          // Plugins section, the way `show-settings` opens the screen itself above.
          if (guiScreenForUiIntent(msg.event.intent) === 'settings-plugins') {
            openSettings('plugins');
            if (commandsInFlightRef.current > 0) {
              pendingIntentRef.current = {
                name: uiIntentCommandName(msg.event.intent),
                text: null,
              };
            }
            break;
          }
          // `/agent` (bare) asks for the switcher — always available on this
          // surface, unlike the session picker, which needs a host that lists sessions.
          if (guiScreenForUiIntent(msg.event.intent) === 'agent-switcher') {
            openAgentSwitcher();
            if (commandsInFlightRef.current > 0) {
              pendingIntentRef.current = {
                name: uiIntentCommandName(msg.event.intent),
                text: null,
              };
            }
            break;
          }
          // A command this surface issued requested a screen the GUI does not have.
          // The command's result follows; the unavailable line answers it (never silent).
          const unavailable = {
            name: uiIntentCommandName(msg.event.intent),
            text: describeUiIntentForGui(msg.event.intent),
          };
          if (commandsInFlightRef.current > 0) {
            pendingIntentRef.current = unavailable;
          } else {
            // No command of ours awaits a reply (a model-run command, a broadcast): say it now.
            appendEntry({
              id: nextId(),
              role: 'command',
              name: unavailable.name,
              content: unavailable.text,
              tone: 'info',
            });
          }
          break;
        }
        // Broadcast session events — a rename/clear executed by the HOST (from any
        // surface, co-driving included) is reflected here; never a silent drop.
        case 'session_renamed': {
          setSessionName(msg.event.name);
          requestSessions();
          break;
        }
        // The host made another session current — drop what this one showed, re-read it all.
        case 'session_switched': {
          rejectPendingAppRequests('The active session changed.');
          if (hosted) {
            const deletion = hostedDeletionRef.current;
            if (deletion !== null) {
              if (deletion.sessionId !== msg.event.sessionId) {
                deletion.destinationId = msg.event.sessionId;
              }
              break;
            }
            // Hosted selections complete through the request-ID acknowledgment, even when the
            // server reuses the same empty chat and consequently emits no switch event.
            if (hostedSelectionRef.current !== null || expectedHostedStatusIdRef.current !== undefined) break;
            noteSessionReady(false);
            markCurrent(msg.event.sessionId);
            sendSelection({ type: 'get-status' });
            break;
          }
          settleSessionChange();
          // Nothing of the old session stays on screen until the new one's answers arrive.
          sessionStatusRef.current = null;
          setSessionStatus(null);
          clearSessionActivity();
          setMessages([]);
          setSessionName(null);
          markCurrent(msg.event.sessionId);
          send({ type: 'get-messages' });
          send({ type: 'get-status' });
          send({ type: 'get-commands' });
          send({ type: 'get-execution-workspace' });
          send({ type: 'get-pending' });
          requestSessions();
          requestSchedules();
          break;
        }
        case 'session_change_succeeded': {
          const pending = hostedSelectionRef.current;
          if (!hosted || pending?.requestId !== msg.requestId) break;
          if (pending.expectedId !== undefined && pending.expectedId !== msg.sessionId) break;
          hostedSelectionRef.current = null;
          expectedHostedStatusIdRef.current = msg.sessionId;
          settleSessionChange(msg.requestId);
          markCurrent(msg.sessionId, msg.requestId);
          sendSelection({ type: 'get-status' });
          break;
        }
        case 'history_cleared': {
          clearCompactionNotices();
          rejectPendingAppRequests('The session history was cleared.');
          rewrittenReadPendingRef.current = false;
          if (hosted) hostedTranscriptRef.current.turnRevision += 1;
          streamingTextRef.current = '';
          turnSegmentsRef.current = [];
          setStreamingText('');
          setMessages([]);
          break;
        }
        case 'error': {
          // The `model_unavailable` notice's model is captured NOW, from the wire frame when it
          // named one or else the status this ref already holds — never read live later from
          // render, which would race the `get-status` below (and any model switch after it).
          const model = msg.model ?? sessionStatusRef.current?.model;
          send({ type: 'get-status' });
          finishTurn((tool) => (tool.status === 'running' ? 'error' : tool.status));
          finishHostedTranscript();
          readRewrittenTranscript();
          setSessionNotices((previous) => [
            ...previous,
            {
              id: nextId(),
              kind: 'session-error',
              message: msg.message,
              ...(msg.code !== undefined && { code: msg.code }),
              ...(msg.provider !== undefined && { provider: msg.provider }),
              ...(model !== undefined && { model }),
              ...(msg.retryAfterSeconds !== undefined && {
                retryAfterSeconds: msg.retryAfterSeconds,
              }),
            },
          ]);
          break;
        }
        // A new or switch this surface asked for was refused; the reason is the toast, and
        // commands in flight are untouched. Only the client that asked is told.
        case 'session_change_failed': {
          const pending = hostedSelectionRef.current;
          if (hosted && (pending === null || pending.requestId !== msg.requestId)) break;
          if (
            msg.requestId !== undefined &&
            !sessionChangeRequestIdsRef.current.has(msg.requestId)
          ) {
            break;
          }
          settleSessionChange(msg.requestId);
          refuseSelection(msg.message, msg.requestId);
          if (hosted) {
            hostedSelectionRef.current = null;
            if (pending?.previousId !== undefined) recheckHostedBinding(pending.previousId);
          }
          setSessionNotices((previous) => [
            ...previous,
            { id: nextId(), kind: 'session-change-refused', message: msg.message },
          ]);
          break;
        }
        // A row's rename landed — refresh the listing so its title (or the live one, if it
        // was current) is current everywhere it shows.
        case 'session_renamed_in_list': {
          requestSessions();
          break;
        }
        case 'session_rename_failed': {
          setSessionNotices((previous) => [
            ...previous,
            { id: nextId(), kind: 'session-change-refused', message: msg.message },
          ]);
          break;
        }
        case 'session_deleted': {
          const deletion = hostedDeletionRef.current;
          if (deletion === null) {
            requestSessions();
          } else if (
            deletion.requestId === msg.requestId &&
            deletion.sessionId === msg.sessionId &&
            deletion.destinationId !== undefined
          ) {
            hostedDeletionRef.current = null;
            recheckHostedBinding(deletion.destinationId);
          }
          break;
        }
        case 'session_delete_failed': {
          const deletion = hostedDeletionRef.current;
          if (deletion !== null) {
            if (deletion.requestId !== msg.requestId) break;
            hostedDeletionRef.current = null;
            // The host may have moved before a later delete step failed.
            recheckHostedBinding(deletion.destinationId ?? deletion.sessionId);
          }
          setSessionNotices((previous) => [
            ...previous,
            { id: nextId(), kind: 'session-change-refused', message: msg.message },
          ]);
          break;
        }
        case 'protocol_error': {
          if (
            executionDetailInputRef.current !== null &&
            msg.message === 'Not permitted for an observer: send-background-task'
          ) {
            setExecutionDetailInput({ taskId: executionDetailInputRef.current, status: 'failed' });
            executionDetailInputRef.current = null;
          }
          if (sessionChangesInFlightRef.current > 0) {
            // A host older than `session_change_failed` refuses a session change with this.
            settleSessionChange();
            refuseSelection(msg.message);
            setSessionNotices((previous) => [
              ...previous,
              { id: nextId(), kind: 'protocol-error', message: msg.message },
            ]);
            break;
          }
          // A command can end in a protocol error instead of a result; a screen it asked for still shows.
          commandsInFlightRef.current = Math.max(0, commandsInFlightRef.current - 1);
          const unavailable = pendingIntentRef.current;
          pendingIntentRef.current = null;
          if (unavailable !== null && unavailable.text !== null) {
            appendEntry({
              id: nextId(),
              role: 'command',
              name: unavailable.name,
              content: unavailable.text,
              tone: 'info',
            });
          }
          setSessionNotices((previous) => [
            ...previous,
            { id: nextId(), kind: 'protocol-error', message: msg.message },
          ]);
          break;
        }
        case 'commands': {
          const catalog = { commands: msg.commands, skills: msg.skills };
          commandCatalogRef.current = catalog;
          setCommandCatalog(catalog);
          break;
        }
        case 'context': {
          // A later status snapshot supplies identity and the latest context when none is known yet.
          if (sessionStatusRef.current !== null) {
            const next = { ...sessionStatusRef.current, context: msg.state };
            sessionStatusRef.current = next;
            setSessionStatus(next);
          }
          break;
        }
        case 'history_changed': {
          // Text in the conversation was redacted in place. What this surface shows is replaced,
          // never appended to: the status (the session's name can change) and the listing are
          // re-read at once, the transcript at once too unless a turn is running, whose own rows a
          // mid-turn snapshot would repeat; that turn keeps streaming and the read follows its end.
          if (msg.rewritten === true) {
            send({ type: 'get-status' });
            requestSessions();
            rewrittenReadPendingRef.current = true;
            if (hosted) hostedTranscriptRef.current.turnRevision += 1;
            if (!turnOpenRef.current) readRewrittenTranscript();
          }
          const compact = msg.compact;
          if (compact?.trigger === 'auto') {
            setSessionNotices((previous) => [
              ...previous,
              {
                id: nextId(),
                kind: 'context-compacted',
                message:
                  compact.beforeUsedPercentage !== undefined &&
                  compact.afterUsedPercentage !== undefined
                    ? `Auto compacted context: ${Math.round(compact.beforeUsedPercentage)}% → ${Math.round(compact.afterUsedPercentage)}%`
                    : 'Auto compacted context',
              },
            ]);
          }
          break;
        }
        case 'session_status': {
          const changedSession = sessionStatusRef.current?.sessionId !== msg.status.sessionId;
          if (hosted) {
            const expectedId = expectedHostedStatusIdRef.current;
            if (
              roleRef.current === null ||
              hostedSelectionRef.current !== null ||
              hostedDeletionRef.current !== null ||
              (expectedId !== undefined && expectedId !== msg.status.sessionId) ||
              !confirmHostedSession(msg.status.sessionId)
            ) break;
            expectedHostedStatusIdRef.current = undefined;
            if (!sessionReadyRef.current) {
              if (changedSession) setMessages([]);
              clearSessionActivity();
              setBindingTimedOut(false);
              noteSessionReady(true);
              clientRef.current?.confirmConnection?.();
              hostedTranscriptRef.current.awaitingExecution = true;
              send({ type: 'get-executing' });
              requestTranscript();
              send({ type: 'get-commands' });
              send({ type: 'get-execution-workspace' });
              send({ type: 'get-pending' });
              send({ type: 'get-prompts' });
              requestSchedules();
            }
          }
          sessionStatusRef.current = msg.status;
          setSessionStatus(msg.status);
          // A rewritten history can change the name; it arrives here, not as a rename event.
          if (msg.status.sessionName !== undefined || (hosted && changedSession)) {
            setSessionName(msg.status.sessionName ?? null);
          }
          break;
        }
        case 'command_result': {
          // A command may change the status (mode, effort, model) or the catalog (plugins, skills).
          send({ type: 'get-status' });
          send({ type: 'get-commands' });
          commandsInFlightRef.current = Math.max(0, commandsInFlightRef.current - 1);
          // A successful `/provider` command run through the raw command path (Add, Edit,
          // Duplicate — Use/Model/Delete already return a fresh snapshot from their own
          // `update-settings` reply) changes the "Providers & Models" list; refresh it if the screen
          // is open, the same way `get-status` above refreshes the model/mode chips. Never touches
          // which section is showing (`refreshSettings`, unlike `openSettings`).
          if (msg.name === 'provider' && msg.success && settingsOpenRef.current) {
            refreshSettings();
          }
          // Identify silence by THIS reply's own `requestId`, not by position or
          // count — see `silentCommandRequestIdsRef` above. No `requestId` (an older host, or a typed
          // command) always falls through to `silent = false`, never the reverse.
          const silent =
            msg.requestId !== undefined && silentCommandRequestIdsRef.current.delete(msg.requestId);
          // A selection made in the agent switcher sheet — its own plain
          // confirmation line answers it, never a conversation card.
          if (resolveSwitchResult(msg.requestId, msg)) break;
          const unavailable = pendingIntentRef.current;
          pendingIntentRef.current = null;
          if (unavailable !== null && msg.success) {
            // The screen that opened is the answer; otherwise the line saying it cannot open is.
            if (unavailable.text !== null) {
              appendEntry({
                id: nextId(),
                role: 'command',
                name: msg.name,
                content: unavailable.text,
                tone: 'info',
              });
            }
            break;
          }
          // A command that starts a turn (a skill) says nothing itself; the turn is its answer.
          if (msg.message.trim().length === 0) break;
          // A change made through a status control confirms itself through the
          // control's own label (the `get-status` refresh above lands it) — no conversation card. A
          // failure still needs saying, as a plain notice rather than a card, and the label is left
          // unchanged since nothing actually applied. A typed command (plain `send`) keeps its card
          // either way — this ONLY silences a change sent via `sendCommandSilently`.
          if (silent) {
            if (!msg.success) {
              setSessionNotices((previous) => [
                ...previous,
                { id: nextId(), kind: 'command-failed', message: msg.message },
              ]);
            }
            break;
          }
          appendEntry({
            id: nextId(),
            role: 'command',
            name: msg.name,
            content: msg.message,
            tone: msg.success ? 'success' : 'error',
          });
          break;
        }
        case 'complete':
        case 'interrupted': {
          send({ type: 'get-status' });
          // The turn ending can advance the queue (its next entry now runs) or, if this
          // was an abort, drop it entirely (`abort()` clears the whole queue) — either way the
          // composer's queued-message row is stale until this reply refreshes it.
          send({ type: 'get-pending' });
          // The turn changed this session's preview, message count and time in the list.
          requestSessions();
          finishTurn((tool) => (tool.status === 'running' ? 'done' : tool.status));
          finishHostedTranscript();
          readRewrittenTranscript();
          break;
        }
      }
    },
    [
      appendEntry,
      canListSessions,
      clearSessionActivity,
      closeExecutionDetail,
      clearCompactionNotices,
      finishTurn,
      finishHostedTranscript,
      confirmHostedSession,
      hosted,
      handleAgentDefinitionsMessage,
      handleAppViewMessage,
      handleExecutionDetailMessage,
      handleExecutionWorkspace,
      handleModelListMessage,
      handleProjectMessage,
      handleSchedulesMessage,
      handleSessionsMessage,
      handleSettingsMessage,
      handleUsageMessage,
      markCurrent,
      noteSessionReady,
      readRewrittenTranscript,
      recheckHostedBinding,
      openAgentSwitcher,
      openSettings,
      refreshSettings,
      requestSchedules,
      requestSessions,
      requestTranscript,
      resolveSwitchResult,
      refuseSelection,
      rejectPendingAppRequests,
      send,
      sendSelection,
      setSessionSidebarOpen,
      settleSessionChange,
      updateActiveTools,
    ],
  );

  const answerPermission = useCallback((id: string, result: TPermissionResultValue): void => {
    if (hosted && !sessionReadyRef.current) return;
    clientRef.current?.send(permissionResponse(id, result));
    setPendingPrompts((prev) => prev.filter((p) => p.id !== id)); // optimistic dismiss (prompt_resolved confirms)
  }, [hosted]);

  const answerAsk = useCallback((id: string, response: TActionResponse): void => {
    if (hosted && !sessionReadyRef.current) return;
    clientRef.current?.send(askResponse(id, response));
    setPendingPrompts((prev) => prev.filter((p) => p.id !== id));
  }, [hosted]);

  const dismissSessionNotice = useCallback((id: string): void => {
    setSessionNotices((previous) => previous.filter((notice) => notice.id !== id));
  }, []);

  useEffect(() => {
    let disposed = false;
    const onStatusChange = (next: TStatus): void => {
      if (disposed) return;
      statusRef.current = next;
      setStatus(next);
      if (next !== 'connected') {
        if (hosted) {
          noteSessionReady(false);
          setBindingTimedOut(false);
          hostedSelectionRef.current = null;
          hostedDeletionRef.current = null;
          expectedHostedStatusIdRef.current = undefined;
          setOwnDriverId(null);
          clearSessionActivity();
        } else {
          // Only a fresh binding can confirm which questions are still open.
          setPendingPrompts([]);
        }
        clearBinding();
        roleRef.current = null;
        setRole(null);
        // A turn that ends while disconnected may send no end frame here. A waiting read stays: a
        // client that resumes replays the turn's end, which makes it; one that reads the whole
        // transcript on reconnect costs at most one more replacing read.
        turnOpenRef.current = false;
      }
      // A reply lost with the connection never arrives; the views waiting on one learn that now.
      if (next !== 'connected') {
        rejectPendingAppRequests();
        clearCompactionNotices();
        closeExecutionDetail();
        if (executionDetailInputRef.current !== null) {
          setExecutionDetailInput({ taskId: executionDetailInputRef.current, status: 'failed' });
          executionDetailInputRef.current = null;
        }
      }
      // Every client learns what it can offer and what is in effect as soon as it is attached.
      if (next === 'connected') {
        setConnectionEpoch((epoch) => epoch + 1);
        // A reply lost with the old connection never arrives; stop waiting for it.
        commandsInFlightRef.current = 0;
        silentCommandRequestIdsRef.current.clear();
        sessionChangesInFlightRef.current = 0;
        sessionChangeRequestIdsRef.current.clear();
        pendingIntentRef.current = null;
        // First, so its reply precedes the session listing the reconnect restore reads.
        client.send({ type: 'get-surface-role' });
        // A reconnect that lands back on the SAME session (the common case) fires no
        // `session_switched` — its own `get-pending` would be missed — so ask here too, or a stale
        // `queuedPrompt` from before the drop keeps showing (with working Edit/Remove) until the
        // turn it was queued behind happens to end.
        if (!hosted) {
          client.send({ type: 'get-commands' });
          client.send({ type: 'get-status' });
          client.send({ type: 'get-pending' });
        }
        // A host that keeps sessions live puts a new connection on its primary session.
        armRestore();
        requestSessions();
        if (!hosted) requestSchedules();
      }
    };
    const inner = makeClient({
      onMessage: (message) => {
        if (!disposed) handleMessage(message);
      },
      onStatusChange,
    });
    // The host is the authority; this only keeps an observer from sending what the host would refuse.
    const client: ISessionClientHandle = {
      connect: () => inner.connect(),
      disconnect: () => inner.disconnect(),
      ...(inner.confirmConnection !== undefined && { confirmConnection: inner.confirmConnection }),
      send: (msg) => {
        if (roleRef.current === 'observe' && !isObserverMessageType(msg.type)) return;
        inner.send(msg);
      },
    };
    clientRef.current = client;
    client.connect();
    return () => {
      disposed = true;
      clearBinding();
      client.disconnect();
      clientRef.current = null;
      rejectPendingAppRequests();
    };
  }, [
    makeClient,
    handleMessage,
    clearCompactionNotices,
    clearSessionActivity,
    clearBinding,
    closeExecutionDetail,
    requestSessions,
    requestSchedules,
    hosted,
    noteSessionReady,
    armRestore,
    rejectPendingAppRequests,
  ]);

  return {
    status,
    ...(hosted && { sessionReady, openingChat, transcriptReady, connectionLost: bindingTimedOut }),
    connectionEpoch,
    messages,
    activeTools,
    streamingText,
    isThinking,
    executionWorkspace,
    sessionName,
    commandCatalog,
    sessionStatus,
    ownDriverId,
    role,
    send,
    sendCommandSilently,
    pendingPrompts,
    queuedPrompt,
    answerPermission,
    answerAsk,
    ...personalUsageState,
    ...executionDetailState,
    executionDetailInput,
    closeExecutionDetail,
    ...modelListState,
    ...projectPanelState,
    ...sessionDirectoryState,
    sessionNotices,
    dismissSessionNotice,
    openSettings,
    ...settingsState,
    openAgentSwitcher,
    ...agentSwitcherState,
    ...schedulesState,
    readAppView,
    callAppTool,
    helpOpen,
    openHelp,
    closeHelp,
  };
}

/** Connect to a `agent` sidecar over WebSocket (loopback / localhost path). */
export function useWsSession(
  url: string,
  options?: ISessionClientOptions,
): IWsSessionState<TConnectionStatus> &
  ISessionBindingAccess & {
    connectionEpoch: number;
    connectionLost: boolean;
    retryConnection(): void;
  } {
  // Retries gave up — the runtime is not coming back by itself. A presentation layer
  // (e.g. `SessionSurface`) reads this to show a banner instead of a callback-driven screen swap.
  const [connectionLost, setConnectionLost] = useState(false);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const hosted = options?.hosted === true;
  const makeClient = useCallback<TMakeSessionClient<TConnectionStatus>>(
    (cb) => createWsSessionClient(url, { ...cb, onGiveUp: () => setConnectionLost(true) }, { hosted }),
    [url, connectionAttempt, hosted],
  );
  const state = useSessionClient(makeClient, options);
  const retryConnection = useCallback((): void => {
    setConnectionLost(false);
    setConnectionAttempt((attempt) => attempt + 1);
  }, []);
  useEffect(() => {
    if (state.status === 'connected' && state.sessionReady !== false) setConnectionLost(false);
  }, [state.sessionReady, state.status]);
  return { ...state, connectionLost: connectionLost || state.connectionLost === true, retryConnection };
}
