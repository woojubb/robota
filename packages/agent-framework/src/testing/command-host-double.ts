import { createTestAgentJobHost } from './agent-job-host-double.js';
import { FAKE_ROOT, NEVER } from './double-constants.js';
import { mergeOverrides, type TOverrides } from './double-overrides.js';

import type { IEditCheckpointRestoreResult } from '../checkpoints/edit-checkpoint-types.js';
import type { ICommandHostAdapters } from '../command-api/host-adapters.js';
import type { ICommandHostContext, ICommandSessionRuntime } from '../command-api/host-context.js';
import type { IMemoryStore } from '../memory/types.js';
import type { IGoalState, IPlanArtifact } from '@robota-sdk/agent-interface/session';

/**
 * A conformant, cast-free `ICommandHostContext` double.
 *
 * ## Why this exists
 *
 * 21 test fixtures reached the command host through a double assertion to it, and another
 * set reaches it through typed literals. They are not carelessness —
 * until now there was nothing honest to reach for. A 46-member contract with 32 optional members
 * means a partial object satisfies the compiler while proving nothing about the real host.
 *
 * The identical problem one layer over was solved by **a conformant double placed where every
 * consumer can reach it** — not a runtime capability host. This is that double for the command
 * axis. It lives beside the contract it doubles (`agent-framework` owns `ICommandHostContext`),
 * behind the already-exported `./testing` subpath, so
 * all three consumer packages reach it with no new dependency edge.
 *
 * ## The property that matters
 *
 * The returned object is typed `ICommandHostContext` with **no assertion**. The compiler refuses it
 * the moment the contract gains a member this file does not answer. A double built through a cast —
 * or through a typed factory that lies — would satisfy a cast check and guarantee nothing.
 *
 * ## What the defaults mean
 *
 * Every default answers *"this host has nothing of that kind"* — empty lists, `undefined` states,
 * resolved promises. That is deliberate: a test that needs a capability to be PRESENT must say so
 * through `overrides`, so the fixture states its own preconditions instead of inheriting them.
 */

/**
 * A restore that touched nothing. Named rather than inlined twice so the two checkpoint members
 * cannot drift apart, and so a reader sees it is "nothing happened", not "it failed".
 */
const EMPTY_RESTORE_RESULT: IEditCheckpointRestoreResult = {
  target: {
    id: 'test-checkpoint',
    sessionId: 'test-command-host',
    sequence: 0,
    prompt: '',
    createdAt: NEVER,
    fileCount: 0,
  },
  restoredCheckpointCount: 0,
  restoredFileCount: 0,
  removedCheckpointCount: 0,
};

/** One expression of "no context used yet", read by both the host and its session runtime. */
const EMPTY_CONTEXT_STATE = {
  maxTokens: 0,
  usedTokens: 0,
  usedPercentage: 0,
  remainingPercentage: 100,
} as const;

/** "No goal is in flight" and "no plan is in flight", as values rather than absent members. */
const EMPTY_GOAL: IGoalState = {
  id: 'test-goal',
  objective: '',
  status: 'stopped',
  iterations: 0,
  maxIterations: 0,
  startedAt: NEVER,
  progress: [],
};

const EMPTY_PLAN: IPlanArtifact = {
  id: 'test-plan',
  objective: '',
  steps: [],
  phase: 'planning',
  createdAt: NEVER,
};

/** No adapter is injected by default — a test that needs one states it through `overrides`. */
const EMPTY_ADAPTERS: ICommandHostAdapters = {};

/** Explicit in-memory absence for command tests; it carries no ambient filesystem authority. */
const EMPTY_MEMORY_STORE: IMemoryStore = {
  loadStartupMemory: () =>
    Promise.resolve({ content: '', path: '', lineCount: 0, truncated: false }),
  list: () => Promise.resolve({ indexPath: '', topicsPath: '', topics: [] }),
  readTopic: () => Promise.resolve(''),
  append: (input) =>
    Promise.resolve({ indexPath: '', topicPath: '', topic: input.topic, deduplicated: false }),
  recall: () => Promise.resolve({ content: '', references: [], truncated: false }),
  getPending: () => Promise.resolve(undefined),
  listPending: () => Promise.resolve([]),
  markPending: (id, status, reason) =>
    Promise.resolve({
      id,
      type: 'project',
      topic: '',
      text: '',
      sourceMessageIds: [],
      confidence: 0,
      createdAt: NEVER,
      reason,
      status,
      updatedAt: NEVER,
    }),
  upsertPending: () => Promise.resolve(),
};

/** Counts doubles so each gets a distinguishable cwd when a test does not name one. */
let doublesCreated = 0;

/**
 * The session-runtime half of the double, published for the same reason the host half is: three
 * fixtures hand-rolled this 18-member contract, and making its members required turned each of
 * those into a compile error with nothing honest to reach for.
 */
export function createTestSessionRuntime(
  overrides?: TOverrides<ICommandSessionRuntime>,
): ICommandSessionRuntime {
  // No cast here either. `as ICommandSessionRuntime` over members of an 18-member contract is the
  // exact defect this double exists to remove, inside the file that removes it. A double built
  // through a helper that casts satisfies a cast check and guarantees nothing.
  const appliedPresetToolLists: {
    allowedTools?: readonly string[];
    deniedTools?: readonly string[];
  }[] = [];
  const base: ICommandSessionRuntime = {
    getSessionId: () => `test-command-host-${doublesCreated}`,
    getHistory: () => [],
    getFullHistory: () => [],
    getMessageCount: () => 0,
    clearHistory: () => {},
    compact: () => Promise.resolve(),
    getContextState: () => EMPTY_CONTEXT_STATE,
    getPermissionMode: () => 'default',
    setPermissionMode: () => {},
    getSessionAllowedTools: () => [],
    getPermissionRules: () => ({ allow: [], deny: [], ask: [] }),
    getRecentPermissionDenials: () => [],
    retryPermissionDenial: () => undefined,
    // Recorded rather than ignored, so a case can assert the live re-application
    // happened. A double that silently swallows a permission change would let the seam regress green.
    applyPresetToolLists: (preset) => {
      appliedPresetToolLists.push(preset);
    },
    getAutoCompactThreshold: () => false,
    setAutoCompactThreshold: () => {},
    getModelId: () => undefined,
    // A chat provider: every capability, continuing from the saved messages.
    getExecutionCapabilities: () => ({
      modelRequests: true,
      requestOptions: true,
      replyStreaming: true,
      compaction: true,
      reconfiguration: true,
      parkedApprovals: true,
      continuation: 'history',
    }),
    getModelEffort: () => 'high',
    // A provider that states nothing about effort; a case about effort overrides it.
    getModelEffortCapability: () => undefined,
    // No tools by default, so a fixture that does not care about the tool surface reports
    // zero schema tokens rather than a made-up figure. A case that does care overrides it.
    getOfferedToolSchemas: () => [],
    addTools: async () => [],
    // An empty prompt with no known composition, so a fixture that does not care about the prompt
    // reports none rather than a made-up one. A case that does care overrides these.
    getSystemMessage: () => '',
    getSystemPromptManifest: () => undefined,
    applyModelOptions: () => {},
    applyAgentName: () => {},
    getActivePresetId: () => 'default',
    setActivePresetId: () => {},
    setParallelSubagentsEnabled: () => {},
  };
  return mergeOverrides(base, overrides);
}

export interface ICreateTestCommandHostOptions {
  /** Overrides applied last, so a test can state exactly the capability it exercises. */
  readonly overrides?: TOverrides<ICommandHostContext>;
  /** Convenience for the common case of shaping only the session runtime. */
  readonly session?: TOverrides<ICommandSessionRuntime>;
  /** The working directory every path-scoped command reads. */
  readonly cwd?: string;
}

export function createTestCommandHost(
  options: ICreateTestCommandHostOptions = {},
): ICommandHostContext {
  doublesCreated += 1;
  const cwd = options.cwd ?? `${FAKE_ROOT}-${doublesCreated}`;
  const sessionRuntime = createTestSessionRuntime(options.session);

  // No assertion anywhere in this object. The compiler refuses it the moment the contract gains a
  // member this file does not answer — which is the entire property the 21 hand-rolled partials lack.
  const base: ICommandHostContext = {
    getSession: () => sessionRuntime,
    getFullHistory: () => [],
    // "no log was validated" — an empty, valid report, matching every other default here.
    validateCurrentSessionReplayLog: () => ({
      logFile: `${cwd}/session.jsonl`,
      entryCount: 0,
      validation: { ok: true, issues: [] },
    }),
    getCwd: () => cwd,
    getCommandInvocationSource: () => 'user',
    clearConversationHistory: () => {},
    // "nothing was pending" — matches a host that keeps no journal.
    abandonUnresolvedExecutions: async () => ({ executionIds: [], message: '' }),
    switchProvider: async () => {},
    // "this host wrote a copy" — a stable id and the default fork name, nothing on disk.
    forkSession: (input) =>
      Promise.resolve({
        sessionId: `test-command-host-${doublesCreated}-fork`,
        name: input?.name ?? `test-command-host-${doublesCreated} (fork)`,
      }),
    // `undefined` is "no interactive renderer is attached" — the headless case, which every
    // command must already handle as a cancellation rather than a silent guess.
    getUserInteraction: () => undefined,
    getActiveOutputStyleId: () => 'default',
    applyPersona: () => {},
    applySelfVerification: () => {},
    applyResponseLanguage: () => {},
    applyOutputStyle: () => {},
    applyPresetSystemPrompt: () => {},
    // An empty array is "every name matched", not "nothing was applied".
    applyCommandModuleSelection: () => [],
    getAutoCompactThresholdSource: () => 'session',
    setAutoCompactThreshold: () => {},
    listCheckpointBranches: () => [],
    forkCheckpointBranch: () => Promise.resolve(EMPTY_RESTORE_RESULT),
    switchCheckpointBranch: () => {},
    // Each goal/plan member answers "nothing is in flight".
    setGoal: () => Promise.resolve(EMPTY_GOAL),
    getGoalState: () => null,
    cancelGoal: () => null,
    setPlan: () => Promise.resolve(EMPTY_PLAN),
    getPlanState: () => null,
    approvePlan: () => EMPTY_PLAN,
    revertPlan: () => EMPTY_PLAN,
    getMemoryStore: () => EMPTY_MEMORY_STORE,
    runWithTerminal: (fn) => fn(),
    getContextState: () => EMPTY_CONTEXT_STATE,
    getAutoCompactThreshold: () => false,
    compactContext: () => Promise.resolve(),
    listCommands: () => [],
    listSkills: () => [],
    // `null` is 'this host has no such skill command' — distinct from a command that ran and failed.
    executeSkillCommandByName: () => Promise.resolve(null),
    listContextReferences: () => [],
    // Each answers "nothing was there": no reference added, none removed, none evicted.
    addContextReference: () => Promise.resolve({ evicted: [], diagnostics: [] }),
    removeContextReference: () => ({}),
    clearContextReferences: () => ({ removed: [] }),
    listEditCheckpoints: () => [],
    inspectEditCheckpoint: () => ({
      target: EMPTY_RESTORE_RESULT.target,
      capturedFiles: [],
      restoreToCheckpoint: { checkpointIds: [], fileCount: 0 },
      rollbackThroughCheckpoint: { checkpointIds: [], fileCount: 0 },
    }),
    restoreEditCheckpoint: () => Promise.resolve(EMPTY_RESTORE_RESULT),
    rollbackEditCheckpoint: () => Promise.resolve(EMPTY_RESTORE_RESULT),
    getUsedMemoryReferences: () => [],
    recordMemoryEvent: () => {},
    listBackgroundTasks: () => [],
    readBackgroundTaskLog: (taskId: string) => Promise.resolve({ taskId, lines: [] }),
    cancelBackgroundTask: () => Promise.resolve(),
    closeBackgroundTask: () => Promise.resolve(),
    getCommandHostAdapters: () => EMPTY_ADAPTERS,
    canHandoffTerminal: () => false,
    getAgentJobCapability: () => createTestAgentJobHost(),
  };

  return mergeOverrides(base, options.overrides);
}
