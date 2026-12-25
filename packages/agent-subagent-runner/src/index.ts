export {
  ChildProcessSubagentRunner,
  createChildProcessSubagentRunnerFactory,
} from './child-process-subagent-runner.js';
export type { IChildProcessSubagentRunnerOptions } from './child-process-subagent-runner.js';

export {
  isSubagentWorkerChildMessage,
  isSubagentWorkerParentMessage,
} from './child-process-subagent-ipc.js';
export {
  decodeAgentDefinitionDto,
  decodeParentContextDto,
  encodeAgentDefinition,
  encodeParentContext,
  restoreAgentDefinition,
  restoreParentContext,
} from './subagent-worker-start-dto.js';
export type {
  ISubagentWorkerAgentDefinitionDto,
  ISubagentWorkerContextFileEntryDto,
  ISubagentWorkerParentContextDto,
} from './subagent-worker-start-dto.js';
export type {
  ISubagentWorkerStartPayload,
  TSubagentWorkerChildMessage,
  TSubagentWorkerParentMessage,
  TSubagentWorkerWireValue,
} from './child-process-subagent-ipc.js';

// No default worker path: "where is my worker file on disk?" is a property of the packaging step,
// which a library cannot know. The composition root states how to start a copy of itself.
export {
  SUBAGENT_WORKER_MODE_FLAG,
  isSubagentWorkerModeArgv,
  type ISubagentWorkerEntry,
} from './worker-entry.js';
export { runSubagentWorkerMain } from './child-process-subagent-worker.js';
export type {
  ISubagentComposedSandbox,
  ISubagentWorkerComposition,
  TParentSandboxSettings,
  TResumeSessionStore,
} from './worker-composition.js';
