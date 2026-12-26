import type { TerminalHandoffController } from './terminal-handoff-controller.js';
import type { ITuiSessionEventNotice } from './tui-session-events.js';
import type { TContextState } from './tui-state-manager.js';
import type { IPendingPermissionRequest } from './types.js';
import type {
  IActionRequest,
  IHistoryEntry,
  TActionResponse,
  TModelEffortSelection,
  TSessionEndReason,
  TPermissionMode,
} from '@robota-sdk/agent-core';
import type { TSessionShutdownOutcome } from '@robota-sdk/agent-framework';
import type { ICommand } from '@robota-sdk/agent-interface/command';
import type {
  IExecutionDetailPage,
  IExecutionDetailCursor,
  IExecutionWorkspaceSnapshot,
} from '@robota-sdk/agent-interface/execution';
import type {
  IInteractiveSessionEvents,
  ISessionListingEntry,
  IToolState,
} from '@robota-sdk/agent-interface/session';

export interface ITuiCommandQueryPort {
  getCommands(filter?: string): ICommand[];
  getSubcommands(commandName: string): ICommand[];
}

export type TTuiSessionUiEventName = 'ui_intent';

export interface ITuiSessionUiEventPort {
  on<E extends TTuiSessionUiEventName>(event: E, handler: IInteractiveSessionEvents[E]): void;
  off<E extends TTuiSessionUiEventName>(event: E, handler: IInteractiveSessionEvents[E]): void;
}

export interface ITuiRuntimeStatusSnapshot {
  permissionMode: TPermissionMode;
  sessionId: string;
  activePresetId?: string;
  effort?: TModelEffortSelection;
  /** The model the session reports, when its host says; absent ⇒ the one this terminal was started with. */
  modelId?: string;
}

export interface ITuiChannelSnapshot {
  history: readonly IHistoryEntry[];
  streamingText: string;
  activeTools: readonly IToolState[];
  isThinking: boolean;
  isAborting: boolean;
  lastErrorMessage: string | null;
  isStalled: boolean;
  sessionEventNotices: readonly ITuiSessionEventNotice[];
  isShuttingDown: boolean;
  pendingPrompt: string | null;
  pendingCount: number;
  executionWorkspaceSnapshot: IExecutionWorkspaceSnapshot | null;
  selectedExecutionEntryId?: string;
  permissionRequest: IPendingPermissionRequest | null;
  pendingUserAction: IActionRequest | null;
  contextState: TContextState;
  /**
   * The sessions the session picker offers, when the host keeps them (a terminal attached to a
   * daemon). Absent ⇒ the picker lists this terminal's own session store. A host that keeps sessions
   * live says which rows run now and how many clients are on each; the picker shows both.
   */
  hostSessions?: readonly ISessionListingEntry[];
  /** How many sealed sessions the host's listing left out while its keys are locked; absent ⇒ none. */
  hostLockedSessionCount?: number;
  /**
   * Changes when the transcript starts over for another session while the App keeps this channel.
   * The terminal prints the transcript once and counts what it printed, so a new transcript is
   * printed from its start. Absent ⇒ the transcript never starts over under this channel.
   */
  transcriptGeneration?: number;
  /**
   * True while this terminal only observes the session: it sends nothing that changes it, and the
   * App offers no key that would. Absent ⇒ the terminal drives the session.
   */
  readOnly?: boolean;
  /**
   * True when this terminal is attached to a session a host runs: leaving only detaches it, and
   * Ctrl-] leaves too. Absent ⇒ the terminal runs its own session, where Ctrl-] means nothing.
   */
  attached?: boolean;
}

/**
 * Complete channel surface visible below the top-level App composition shell.
 *
 * Deliberately excludes the concrete-session, concrete-registry and mutable-state-manager
 * compatibility escapes retained by TuiInteractionChannel for non-React consumers.
 */
export interface ITuiAppChannelPort {
  readonly terminalHandoffController: TerminalHandoffController | undefined;
  /** The name shown for the session; a change of it is announced like any other change. */
  readonly sessionName: string | undefined;
  start(): Promise<void>;
  /** Tears the channel down and resolves with what became of the session it left. */
  stop(): Promise<TSessionShutdownOutcome>;
  subscribe(onChange: () => void): () => void;
  getSnapshot(): ITuiChannelSnapshot;
  getCommandQueryPort(): ITuiCommandQueryPort;
  getSessionUiEventPort(): ITuiSessionUiEventPort;
  getRuntimeStatusSnapshot(fallbackPermissionMode: TPermissionMode): ITuiRuntimeStatusSnapshot;
  addEntry(entry: IHistoryEntry): void;
  handleInput(input: string): Promise<void>;
  abort(): void;
  cancelQueue(): void;
  stopWaitingSelfPacedLoop(): Promise<void>;
  shutdown(options?: { reason?: TSessionEndReason }): Promise<void>;
  selectExecutionWorkspaceEntry(entryId: string): void;
  readExecutionWorkspaceDetail(
    entryId: string,
    cursor?: IExecutionDetailCursor,
  ): Promise<IExecutionDetailPage>;
  sendAgentJob(taskId: string, input: string): Promise<void>;
  resolveUserAction(request: IActionRequest, response: TActionResponse): void;
}
