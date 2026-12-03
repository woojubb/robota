import {
  SealedSessionUnreadableError,
  isSealedSessionUnreadableError,
  loadSessionForUpdate,
} from '@robota-sdk/agent-session';

import type { IInteractiveSessionRecord, IInteractiveSessionStore } from './session-store-types.js';
import type {
  IBackgroundJobGroupState,
  TBackgroundJobGroupEvent,
} from '../background-tasks/index.js';
import type { ISkillActivationEvent } from '../commands/skill-activation-events.js';
import type { IContextReferenceItem } from '../context/context-reference-inventory.js';
import type { IMemoryEvent, IMemoryReference } from '../memory/automatic-memory-types.js';
import type { IHistoryEntry } from '@robota-sdk/agent-core';
import type {
  IBackgroundTaskState,
  TBackgroundTaskEvent,
} from '@robota-sdk/agent-interface/execution';
import type {
  IGoalState,
  IPlanArtifact,
  IActiveBranchPointer,
  ISessionLoopState,
  TSessionLoadOutcome,
} from '@robota-sdk/agent-interface/session';
import type { Session } from '@robota-sdk/agent-session';

/** Hears of the saves a store refused for a sealed session, and of the saves that went through. */
export interface ISaveRefusalReporter {
  refused(error: SealedSessionUnreadableError): void;
  saved(sessionId: string): void;
}

/**
 * Reports a save the store refused because the sealed file there cannot be proven safe to replace —
 * once per session and reason, since every later turn would be refused for the same one. A save that
 * goes through ends the episode, so a refusal after it is reported again. What it reports is the
 * refusal's fixed text, which carries no content.
 */
export function createRefusedSaveReporter(
  report: (error: SealedSessionUnreadableError) => void,
): ISaveRefusalReporter {
  const reported = new Map<string, SealedSessionUnreadableError['reason']>();
  return {
    refused(error) {
      if (reported.get(error.sessionId) === error.reason) return;
      reported.set(error.sessionId, error.reason);
      report(error);
    },
    saved(sessionId) {
      reported.delete(sessionId);
    },
  };
}

/**
 * The refusal a `locked` load means for a writer, in the store's own words: keys that are locked, no
 * keys at all in this process (never "unlock" then — nothing here would open it), or a session this
 * store holds whose file changed since.
 */
function lockedRefusal(
  sessionId: string,
  outcome: Extract<TSessionLoadOutcome, { status: 'locked' }>,
): SealedSessionUnreadableError {
  return new SealedSessionUnreadableError(sessionId, outcome.reason ?? 'locked');
}

/**
 * Persist the current session state to the session store.
 * Ordinary turn snapshots are best-effort. Callers that acknowledge durable work can request
 * strict writes so a failed or unreadable store never appears to have accepted that work.
 *
 * Best-effort is not silent for a sealed session the store will not replace — a locked record the
 * store does not hold, or a save it refused: `refusals` hears of it, so the person learns their
 * turns are not being saved instead of finding out at the next resume, and of the next save that
 * goes through.
 */
export function persistSession(
  sessionStore: IInteractiveSessionStore,
  session: Session,
  sessionName: string | undefined,
  cwd: string,
  history: IHistoryEntry[],
  backgroundState?: {
    tasks: readonly IBackgroundTaskState[];
    events: readonly TBackgroundTaskEvent[];
    groups?: readonly IBackgroundJobGroupState[];
    groupEvents?: readonly TBackgroundJobGroupEvent[];
  },
  memoryState?: {
    events: readonly IMemoryEvent[];
    usedReferences: readonly IMemoryReference[];
  },
  skillActivationState?: {
    events: readonly ISkillActivationEvent[];
  },
  contextReferenceState?: {
    references: readonly IContextReferenceItem[];
  },
  sandboxState?: {
    snapshotId?: string;
  },
  goalState?: IGoalState,
  planState?: IPlanArtifact,
  activeBranchState?: IActiveBranchPointer,
  strict = false,
  sessionLoops?: readonly ISessionLoopState[],
  refusals?: ISaveRefusalReporter,
  restoreTransaction = false,
  durable = false,
): void {
  if (durable && (!strict || restoreTransaction)) {
    throw new Error('A durable checkpoint requires a strict session save.');
  }
  const saveDurable = durable ? sessionStore.saveDurable?.bind(sessionStore) : undefined;
  if (durable && saveDurable === undefined) {
    throw new Error('This session store does not support durable checkpoints.');
  }

  try {
    const sessionId = session.getSessionId();
    // This reads the stored record to preserve members it does not own, so a load that
    // failed for any reason OTHER than "no record" must not be treated as "no record" — writing
    // then replaces a file this build merely cannot read with a fresh one, and that file is the
    // only copy.
    const outcome = loadSessionForUpdate(sessionStore, sessionId);
    if (outcome.status !== 'valid' && outcome.status !== 'missing') {
      if (outcome.status === 'locked') refusals?.refused(lockedRefusal(sessionId, outcome));
      if (strict) throw new Error(`Session record cannot be updated: ${outcome.status}`);
      return;
    }
    const existing = outcome.status === 'valid' ? outcome.record : undefined;
    const sandboxSnapshotId = sandboxState?.snapshotId ?? existing?.sandboxSnapshotId;
    const record = buildInteractiveSessionRecord({
      session,
      sessionId,
      sessionName: sessionName ?? existing?.name,
      cwd,
      history,
      createdAt: existing?.createdAt,
      backgroundState,
      memoryState,
      skillActivationState,
      contextReferenceState,
      ...(sandboxSnapshotId !== undefined ? { sandboxSnapshotId } : {}),
      ...(goalState !== undefined ? { goalState } : {}),
      ...(planState !== undefined ? { planState } : {}),
      ...(activeBranchState !== undefined ? { activeBranchState } : {}),
      ...(sessionLoops !== undefined || existing?.sessionLoops !== undefined
        ? { sessionLoops: sessionLoops ?? existing?.sessionLoops }
        : {}),
    });
    if (restoreTransaction && !sessionStore.saveRestoreTransaction) {
      throw new Error('Restoring schedules requires an atomic session store.');
    }
    const acknowledgment: unknown = saveDurable
      ? saveDurable(record)
      : restoreTransaction
        ? sessionStore.saveRestoreTransaction?.(record)
        : sessionStore.save(record);
    if (
      acknowledgment !== null &&
      (typeof acknowledgment === 'object' || typeof acknowledgment === 'function') &&
      'then' in acknowledgment &&
      typeof acknowledgment.then === 'function'
    ) {
      void Promise.resolve(acknowledgment).catch(() => undefined);
      throw new Error('Session store must acknowledge synchronously');
    }
    if (durable && acknowledgment !== undefined) {
      throw new Error('Session store did not confirm the durable checkpoint.');
    }
    if (restoreTransaction) {
      if (
        typeof acknowledgment !== 'object' ||
        acknowledgment === null ||
        !('status' in acknowledgment)
      ) {
        throw new Error('Restore commit outcome is unknown.');
      }
      if (acknowledgment.status !== 'committed') {
        throw new Error('Restore commit outcome is unknown.', {
          cause: 'error' in acknowledgment ? acknowledgment.error : undefined,
        });
      }
    }
    refusals?.saved(sessionId);
  } catch (error) {
    if (isSealedSessionUnreadableError(error)) refusals?.refused(error);
    if (strict) throw error;
    // allow-fallback: persistence is best-effort for interactive execution and must not break a turn
  }
}

/** Everything of a running session's own state that a save of its record carries. */
export interface ISessionStateForSave {
  readonly sessionName?: string;
  readonly cwd: string;
  readonly history: IHistoryEntry[];
  readonly backgroundState?: IBuildInteractiveSessionRecordInput['backgroundState'];
  readonly memoryState?: IBuildInteractiveSessionRecordInput['memoryState'];
  readonly skillActivationState?: IBuildInteractiveSessionRecordInput['skillActivationState'];
  readonly contextReferenceState?: IBuildInteractiveSessionRecordInput['contextReferenceState'];
  readonly sandboxSnapshotId?: string;
  readonly goalState?: IGoalState;
  readonly planState?: IPlanArtifact;
  readonly activeBranchState?: IActiveBranchPointer;
  readonly sessionLoops?: readonly ISessionLoopState[];
}

/**
 * Writes `state` and the live conversation as a NEW record under `copy.id`, built the way
 * {@link persistSession} builds one, as an ordinary save of the owner's content: a running session
 * holds only content its claim's gate let in. Nothing is read first: the copy is all this session's
 * own state, and it never replaces another record's members.
 */
export function saveSessionCopy(
  sessionStore: IInteractiveSessionStore,
  session: Session,
  copy: { readonly id: string; readonly name: string },
  state: ISessionStateForSave,
): void {
  sessionStore.save(
    buildInteractiveSessionRecord({
      session,
      sessionId: copy.id,
      recordId: copy.id,
      sessionName: copy.name,
      cwd: state.cwd,
      history: state.history,
      backgroundState: state.backgroundState,
      memoryState: state.memoryState,
      skillActivationState: state.skillActivationState,
      contextReferenceState: state.contextReferenceState,
      ...(state.sandboxSnapshotId !== undefined
        ? { sandboxSnapshotId: state.sandboxSnapshotId }
        : {}),
      ...(state.goalState !== undefined ? { goalState: state.goalState } : {}),
      ...(state.planState !== undefined ? { planState: state.planState } : {}),
      ...(state.activeBranchState !== undefined
        ? { activeBranchState: state.activeBranchState }
        : {}),
      ...(state.sessionLoops !== undefined ? { sessionLoops: state.sessionLoops } : {}),
    }),
    { provenance: 'owner' },
  );
}

interface IBuildInteractiveSessionRecordInput {
  session: Session;
  sessionId: string;
  /** The id the record is written under, when it is not the live conversation's own (a copy). */
  recordId?: string;
  sessionName?: string;
  cwd: string;
  history: IHistoryEntry[];
  createdAt?: string;
  backgroundState?: {
    tasks: readonly IBackgroundTaskState[];
    events: readonly TBackgroundTaskEvent[];
    groups?: readonly IBackgroundJobGroupState[];
    groupEvents?: readonly TBackgroundJobGroupEvent[];
  };
  memoryState?: {
    events: readonly IMemoryEvent[];
    usedReferences: readonly IMemoryReference[];
  };
  skillActivationState?: {
    events: readonly ISkillActivationEvent[];
  };
  contextReferenceState?: {
    references: readonly IContextReferenceItem[];
  };
  sandboxSnapshotId?: string;
  goalState?: IGoalState;
  planState?: IPlanArtifact;
  activeBranchState?: IActiveBranchPointer;
  sessionLoops?: readonly ISessionLoopState[];
}

function buildInteractiveSessionRecord(
  input: IBuildInteractiveSessionRecordInput,
): IInteractiveSessionRecord {
  const conversation = input.session.getConversationSnapshot();
  const systemPromptManifest = input.session.getSystemPromptManifest();
  return {
    id: input.recordId ?? conversation.id,
    ...(input.goalState !== undefined ? { goal: input.goalState } : {}),
    ...(input.planState !== undefined ? { plan: input.planState } : {}),
    ...(input.activeBranchState !== undefined ? { activeBranch: input.activeBranchState } : {}),
    ...(input.sessionLoops !== undefined ? { sessionLoops: [...input.sessionLoops] } : {}),
    ...(input.sessionName !== undefined ? { name: input.sessionName } : {}),
    cwd: conversation.cwd,
    createdAt: input.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: conversation.messages,
    ...(conversation.pendingExecution ? { pendingExecution: conversation.pendingExecution } : {}),
    history: input.history,
    systemPrompt: input.session.getSystemMessage(),
    ...(systemPromptManifest !== undefined ? { systemPromptManifest } : {}),
    toolSchemas: input.session.getToolSchemas(),
    ...(input.sandboxSnapshotId !== undefined
      ? { sandboxSnapshotId: input.sandboxSnapshotId }
      : {}),
    ...buildBackgroundRecordFields(input.backgroundState),
    ...buildMemoryRecordFields(input.memoryState),
    ...buildSkillActivationRecordFields(input.skillActivationState),
    ...buildContextReferenceRecordFields(input.contextReferenceState),
  };
}

function buildBackgroundRecordFields(
  state: IBuildInteractiveSessionRecordInput['backgroundState'],
): Partial<IInteractiveSessionRecord> {
  if (!state) return {};
  return {
    backgroundTasks: [...state.tasks],
    backgroundTaskEvents: [...state.events],
    backgroundJobGroups: [...(state.groups ?? [])],
    backgroundJobGroupEvents: [...(state.groupEvents ?? [])],
  };
}

function buildMemoryRecordFields(
  state: IBuildInteractiveSessionRecordInput['memoryState'],
): Partial<IInteractiveSessionRecord> {
  if (!state) return {};
  return {
    memoryEvents: [...state.events],
    usedMemoryReferences: [...state.usedReferences],
  };
}

function buildSkillActivationRecordFields(
  state: IBuildInteractiveSessionRecordInput['skillActivationState'],
): Partial<IInteractiveSessionRecord> {
  if (!state) return {};
  return { skillActivationEvents: [...state.events] };
}

function buildContextReferenceRecordFields(
  state: IBuildInteractiveSessionRecordInput['contextReferenceState'],
): Partial<IInteractiveSessionRecord> {
  if (!state) return {};
  return { contextReferences: [...state.references] };
}
