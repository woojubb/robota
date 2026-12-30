export {
  BackgroundTaskError,
  BackgroundTaskManager,
  isBuiltInRestoreManager,
  nextScheduledFireOnOrAfter,
  createToolInvocationBackgroundTaskRunner,
  getBackgroundTaskTransitions,
  isTerminalBackgroundTaskStatus,
  transitionBackgroundTaskStatus,
  appendPrefixedLogLines,
  createBackgroundTaskLogPage,
  createLimitedOutputCapture,
  DEFAULT_BACKGROUND_TASK_LOG_PAGE_SIZE,
  deliverToObservers,
  OBSERVER_FAILURE_WARNING_CODE,
  reportObserverFailureAsConsoleWarning,
} from './background-tasks/index.js';
export type {
  IObserverFailure,
  TObserverFailureReporter,
  IBackgroundTaskHandle,
  IBackgroundTaskManager,
  IBackgroundTaskIdReservation,
  IPreparedRestoredSchedules,
  IBackgroundTaskManagerOptions,
  IBackgroundTaskRunner,
  IBackgroundTaskStart,
  IKeptTaskWorktree,
  IScheduleEditPatch,
  IScheduledFireTimeOptions,
  IToolInvocationAdopter,
  TBackgroundTaskIdFactory,
  TBackgroundTaskRunnerEvent,
  TBackgroundTaskTransitionEvent,
  ICreateLimitedOutputCaptureOptions,
  ILimitedOutputCapture,
} from './background-tasks/index.js';
export {
  createProviderFromExactProfile,
  createProviderFromProfile,
  resolveProfileApiKey,
  TRANSPORT_ENVIRONMENT,
  connectionEnvironmentNames,
  findConnectionEnvironmentDivergence,
  sealConnectionEnvironment,
  verifyConnectionEnvironment,
} from './providers/index.js';
export type { IConnectionEnvironmentCheck } from './providers/index.js';
export {
  SubagentManager,
  WorktreeSubagentRunner,
  createWorktreeSubagentRunner,
  firstSubagentToolArgument,
  // The single answer to "which directory does this subagent run in".
  subagentExecutionRoot,
} from './subagents/index.js';
// The parameter type of the function directly above. Exported so a caller can name what
// it passes.
export type { ISubagentExecutionEnvelope } from './subagents/index.js';
// `ISubagentSpawnRequest` and `ISubagentJobResult` are NOT here. They are owned by
// `@robota-sdk/agent-interface/execution` now, and re-publishing another package's symbols from this
// barrel is the pass-through re-export the repo bans. Only the runtime SPI is this package's to export.
export type {
  IPreparedSubagentWorktree,
  ISubagentJobHandle,
  ISubagentJobStart,
  ISubagentManager,
  ISubagentManagerOptions,
  ISubagentRunner,
  ISubagentWorktreeAdapter,
  ISubagentWorktreePrepareRequest,
  IWorktreeSubagentRunnerOptions,
} from './subagents/index.js';
