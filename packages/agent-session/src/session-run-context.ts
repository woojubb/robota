import type { TTrackBackgroundHook } from './background-hooks.js';
import type { ContextWindowTracker } from './context-window-tracker.js';
import type { TSessionLogData } from './session-logger.js';
import type { ISessionOptions } from './session-types.js';
import type {
  ConversationAgent,
  TExecutionProvider,
  IExecutionJournal,
  IContextWindowState,
  IModelFallbackNotice,
  IHookTypeExecutor,
  ISubprocessTraceEnv,
  TTextDeltaCallback,
  TThinkingDeltaCallback,
  TModelEffortSelection,
} from '@robota-sdk/agent-core';

/** Dependencies injected by Session.run() */
export interface IRunContext {
  sessionId: string;
  cwd: string;
  model: string;
  /** Model-effort selection for informational model-call hooks. */
  effort?: TModelEffortSelection;
  /** Current permission mode — passed to all hook inputs as permission_mode */
  permissionMode?: string;
  /** Absolute path to session transcript file — passed to all hook inputs as transcript_path */
  transcriptPath?: string;
  agent: ConversationAgent;
  aiProvider: TExecutionProvider;
  contextTracker: ContextWindowTracker;
  hooks: Record<string, unknown> | undefined;
  hookTypeExecutors: readonly IHookTypeExecutor[];
  /** Owns the hooks the run fires without awaiting them. */
  trackBackground?: TTrackBackgroundHook;
  sessionStartStdout: string;
  log: (event: string, data: TSessionLogData) => void;
  /** Abort must not rewrite history. `hookTraceEnv` is the prompt's, for PreCompact. */
  compact: (
    signal?: AbortSignal,
    hookTraceEnv?: ISubprocessTraceEnv,
    executionJournal?: IExecutionJournal,
  ) => Promise<void>;
  persistSession: () => void;
  /** Synchronous durable checkpoint before a newly recorded turn can cause an external effect. */
  checkpointHistory?: () => void;
  getSessionStore: () => boolean;
  clearSessionStartStdout: () => void;
  maxTurns?: number;
  onTextDelta?: TTextDeltaCallback;
  onThinkingDelta?: TThinkingDeltaCallback;
  onContextUpdate?: (state: IContextWindowState) => void;
  onToolExecution?: ISessionOptions['onToolExecution'];
  onProviderCall?: ISessionOptions['onProviderCall'];
  /** Tell the session's owner a request moved to another model, so it can say so. */
  emitProviderFallback?: (notice: IModelFallbackNotice) => void;
  knownToolNames?: readonly string[];
}
