/**
 * The contracts the execution controller is driven through.
 *
 * The seam is not arbitrary. These three describe what a CALLER supplies and what a submission
 * CARRIES; the class beside them describes what the controller DOES with those. It is the same
 * split `turn-contracts.ts` makes one package over.
 */

import type { TPromptHistoryRecorder } from './interactive-session-prompt-history.js';
import type { ILivePromptTracePort } from './interactive-session-live-prompt-trace.js';
import type { IExecutionResult } from './types.js';
import type { IFrameworkHost } from '../host/framework-host.js';
import type { IMemoryEvent } from '../memory/automatic-memory-types.js';
import type { IProviderErrorGuidance } from '../utils/error-humanizer.js';
import type { TWorkspaceProjectAccess } from '../workspace-trust/index.js';
import type { IContextWindowState } from '@robota-sdk/agent-core';
import type { IExecutionWorkspaceSnapshot } from '@robota-sdk/agent-interface/execution';
import type { ISubmitOptions, ITurnHandle, TTurnSource } from '@robota-sdk/agent-interface/session';
import type { ISessionExecutionJournal, Session } from '@robota-sdk/agent-session';

export interface IExecutionControllerCallbacks {
  getSession: () => Session;
  getSessionOrThrow: () => Session;
  /** The durable journal of this session's managed turns; absent when the host keeps none. */
  getExecutionJournal?: () => ISessionExecutionJournal | undefined;
  assertManagedRestartWriter?: (sessionId: string) => void;
  getCwd: () => string;
  /**
   * The host's file access, stated even when the host lends none (`undefined`): an Edit diff then
   * carries no context lines from the file.
   */
  files: IFrameworkHost['files'];
  getProjectAccess: () => TWorkspaceProjectAccess;
  providerErrorGuidance?: IProviderErrorGuidance;
  promptFileReferenceTag?: string;
  getContextState: () => IContextWindowState;
  getExecutionWorkspaceSnapshot: () => IExecutionWorkspaceSnapshot;
  emit: <E extends string>(event: E, ...args: unknown[]) => void;
  persistSession: (strict?: boolean) => void;
  /** Strict only when this interactive session has an enabled record store. */
  checkpointHistory: () => void;
  livePromptTrace?: ILivePromptTracePort;
  /**
   * Optional post-turn auto-capture. When set (surface supplied `automaticMemory`), it is
   * `await`ed in the executePrompt `finally` immediately BEFORE `persistSession()` on the completed-turn path,
   * so the returned `IMemoryEvent`s (recorded via the history tracker) land in THIS turn's persisted record.
   * Absent ⇒ capture OFF. It extracts/evaluates/curates through the injected `IMemoryStore` and returns the
   * events; the controller records them + swallows any error to a skip (a capture bug never breaks the turn).
   */
  captureMemory?: (input: {
    userMessage: string;
    assistantMessage: string;
  }) => Promise<IMemoryEvent[]>;
  /**
   * Optional per-turn recall. When set (surface supplied a `recallMemory` policy), it is
   * called at turn START with the turn's input and returns a rendered `<recalled-memory>` block (or '') to
   * inject EPHEMERALLY into that turn's model call (never persisted), plus the `memory_retrieved` events the
   * recall produced. Absent ⇒ recall OFF (startup-only injection). The controller guards the call
   * (a recall failure skips injection, never breaks the turn) and — mirroring `captureMemory` above — records
   * the returned events itself in the `finally`, AFTER the turn's own messages are in history, so a recall
   * notice never renders ahead of the user message that triggered it.
   */
  recallMemory?: (query: string) => Promise<{ context: string; events: IMemoryEvent[] }>;
  /**
   * Optional prompt-history append, called once per prompt turn right after
   * `user_message` is emitted, with the turn's source and driver so the recorder can keep only what
   * the owner typed. Absent ⇒ prompt history OFF.
   */
  recordPrompt?: TPromptHistoryRecorder;
  /** Keep the title source separate when a turn's display also includes attached filenames. */
  setAttachmentTitleInput?: (input: string) => void;
  /** Runs after turn history is final but before the turn handle settles or the next input drains. */
  onWakeTurnFinalizing?: (
    wakeTaskId: string,
    result: IExecutionResult | undefined,
    outcome: 'success' | 'failure' | 'interrupted',
    toolExecutions: readonly ICompletedToolExecution[],
  ) => Promise<void>;
  /**
   * Provider tool name → source `/command` name, for the projected model-command tools this
   * session assembled (`model-command-tool-projection.ts`). Read at `tool_start` so the emitted
   * `IToolState.commandName` lets a surface show "Ran /<name>" without hardcoding the tool prefix.
   */
  modelCommandToolNames?: ReadonlyMap<string, string>;
}

export interface ICompletedToolExecution {
  name: string;
  args: unknown;
  success: boolean;
}

/** Options threaded through submit/executePrompt for non-user turns. */
export interface ITurnOptions extends ISubmitOptions {
  turnSource?: TTurnSource;
  /** Private activity reservation transferred to execution when the accepted turn starts. */
  activityPermit?: {
    beginExecution(): void;
    finishExecution(): void;
  };
  /** Host-owned preparation runs only after this accepted turn owns foreground execution. */
  preparePrompt?: () => Promise<string>;
  /** When set, the in-flight wake for this background task id is cleared on turn completion. */
  wakeTaskId?: string;
}

/** One queued input awaiting its turn (attributed). */
export interface IQueuedInput {
  readonly input: string;
  readonly displayInput?: string;
  readonly rawInput?: string;
  readonly options: ITurnOptions;
  /** This already-accepted submission's identity. Every terminal path settles by it. */
  readonly turnId: string;
}

/**
 * A submit callback that optionally carries turn options (default = user turn).
 *
 * The handle comes back and this callback's callers do not read it — the drain
 * re-submits an input whose handle its original submitter already holds. Not reading a value is not
 * a reason to declare that it might not exist: a `| void` return would describe a submission that
 * answers with nothing, which does not happen on either path. An ignored return is the caller's
 * business; a wider type is everyone's.
 */
export type TSubmitFn = (
  prompt: string,
  displayInput?: string,
  rawInput?: string,
  options?: ISubmitOptions,
) => Promise<ITurnHandle>;

/** Resume one complete already-accepted queue entry without re-entering public submit. */
export type TResumeQueuedTurnFn = (entry: IQueuedInput) => Promise<void>;
