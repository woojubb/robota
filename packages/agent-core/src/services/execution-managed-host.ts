import type { TAgentExecutionConfig } from '../interfaces/agent';
import type { IRecoverableExecutionJournal } from '../interfaces/execution-journal';
import type { IManagedToolReceipt, TManagedToolBatch } from '../interfaces/managed-provider';
import type { ITokenUsageWithPromptCache } from '../interfaces/token-usage';
import type { IToolSchema } from '../interfaces/tool-schema';
import type { ConversationStore } from '../managers/conversation-store';
import { createAbortError } from '../utils/abort-classification';
import { ExecutionRecoveryError } from '../utils/execution-recovery-error';
import { isUniversalValueEqual } from '../utils/universal-value-equal';
import { randomId } from '../utils/random-id';
import { captureExecutionCheckpoint } from './execution-checkpoint';
import { commitManagedToolFrame } from './execution-journal';
import { hasRoundCapacity, resolveMaxExecutionRounds } from './execution-pipeline';
import { restoreJournaledRound } from './execution-resume';
import type { IRoundDependencies } from './execution-round-types';
import type { IExecutionContext, IExecutionRoundState } from './execution-types';
import { isCommittedUsageKey, withCommittedUsage } from './execution-usage';
import { readCallUsage } from '../context/call-cost';

/** Exercise the host-owned tool boundary without enabling a managed production route. */
export function createManagedToolExecutor(input: {
  journal: IRecoverableExecutionJournal;
  store: ConversationStore;
  conversationId: string;
  context: IExecutionContext;
  config: TAgentExecutionConfig;
  tools: readonly IToolSchema[];
  state: IExecutionRoundState;
  deps: IRoundDependencies;
  /** The window the host planned with, resolved over the managed provider; absent when it states none. */
  contextWindow?: number;
  /**
   * Usage arrives only as host events, so a frame cannot carry its own. Each newly submitted frame
   * claims the report of the native request that produced it, which the journaled frame records.
   */
  claimFrameUsage: (frameId: string) => ITokenUsageWithPromptCache | undefined;
  /** Frame identities a live connection committed in earlier turns; history does not keep them. */
  earlierFrameIds?: readonly string[];
}): {
  execute(frame: TManagedToolBatch): Promise<readonly IManagedToolReceipt[]>;
  assertHealthy(): void;
  getState(): IExecutionRoundState;
  /** The frames and actions whose journal append was acknowledged, in the order they were. */
  acknowledged(): { frameIds: string[]; actionIds: string[] };
  /** Revoke the callback and settle any in-flight frame before releasing turn ownership. */
  close(): Promise<void>;
} {
  const { store, conversationId, context, config, deps, contextWindow } = input;
  // What the journal acknowledged, counted at the append: a frame a cancel cut still counts.
  const acknowledgedFrames = new Set<string>();
  const acknowledgedActions = new Set<string>();
  const journal: IRecoverableExecutionJournal = {
    read: (executionId) => input.journal.read(executionId),
    append: async (record) => {
      await input.journal.append(record);
      if (record.kind === 'managed-frame') acknowledgedFrames.add(record.response.id);
      else if (record.kind === 'tool-result') acknowledgedActions.add(record.actionId);
    },
  };
  const tools = structuredClone(input.tools);
  const maxRounds = resolveMaxExecutionRounds(config, context);
  const controller = new AbortController();
  const signal = context.signal
    ? AbortSignal.any([context.signal, controller.signal])
    : controller.signal;
  let state = input.state;
  let started = false;
  let stopped = false;
  let failed = false;
  let failure: unknown;
  let closed = false;
  let closing: Promise<void> | undefined;
  let active:
    | {
        frame: TManagedToolBatch;
        promise: Promise<readonly IManagedToolReceipt[]>;
      }
    | undefined;
  // Identities committed before this turn began stay unusable for it.
  const earlierFrameIds = new Set<string>(input.earlierFrameIds);
  const earlierCallIds = new Set<string>();
  for (const message of store.getMessages()) {
    earlierFrameIds.add(message.id);
    if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) earlierCallIds.add(call.id);
    } else if (message.role === 'tool') earlierCallIds.add(message.toolCallId);
  }
  const settled = new Map<
    string,
    { frame: TManagedToolBatch; receipts: readonly IManagedToolReceipt[] }
  >();

  const conflict = (message: string): ExecutionRecoveryError =>
    new ExecutionRecoveryError('EXECUTION_RECOVERY_CONFLICT', message);
  const required = (message: string): ExecutionRecoveryError =>
    new ExecutionRecoveryError('EXECUTION_RECOVERY_REQUIRED', message);
  const rejectAndLatch = (error: unknown): Promise<never> => {
    failed = true;
    failure = error;
    controller.abort(error);
    return Promise.reject(error);
  };

  async function perform(
    frame: TManagedToolBatch,
    usage: ITokenUsageWithPromptCache | undefined,
  ): Promise<readonly IManagedToolReceipt[]> {
    signal.throwIfAborted();
    if (context.executionId.length === 0 || context.conversationId !== conversationId)
      throw conflict('Managed turn identity differs from its host');
    if (!started) {
      started = true;
      const previous = await journal.read(context.executionId);
      signal.throwIfAborted();
      if (previous.length > 0) throw required('A previous managed turn requires explicit recovery');
    }
    if (stopped || !hasRoundCapacity(state.currentRound, maxRounds))
      throw conflict('Managed turn has no remaining tool round capacity');

    const nextState: IExecutionRoundState = { ...state, currentRound: state.currentRound + 1 };
    const callId = randomId();
    const checkpoint = captureExecutionCheckpoint(
      store.getMessages(),
      nextState,
      context,
      config,
      maxRounds,
      contextWindow,
      deps.toolExecutionService.getLoadedDeferredTools(),
    );
    // The journal records the request's usage as a model-step response carries it, so recovery
    // commits it by the same rule; the provider's own frame stays the key for replay equality.
    const journaled: TManagedToolBatch =
      usage === undefined ? frame : withCommittedUsage(frame, readCallUsage(usage));
    const committed = await commitManagedToolFrame(
      journal,
      {
        executionId: context.executionId,
        callId,
        providerId: config.defaultModel.provider,
        modelId: config.defaultModel.model,
        checkpoint,
        tools,
      },
      journaled,
    );
    signal.throwIfAborted();
    const restored = await restoreJournaledRound(
      store,
      conversationId,
      {
        executionId: context.executionId,
        callId,
        journal,
        includeReceipts: true,
        ...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {}),
        signal,
        onExecutionEvent: context.onExecutionEvent,
      },
      deps,
      undefined,
      config,
      context.onExecutionEvent,
    );
    if (!restored.receipts || restored.receipts.length !== committed.toolCalls.length)
      throw required('Managed tool frame has no complete durable receipts');
    state = restored.state;
    stopped = restored.stop;
    const receipts = structuredClone(restored.receipts);
    settled.set(frame.id, { frame, receipts });
    return structuredClone(receipts);
  }

  const execute = (frame: TManagedToolBatch): Promise<readonly IManagedToolReceipt[]> => {
    if (failed) return Promise.reject(failure);
    if (closed) return Promise.reject(conflict('Managed turn has ended'));
    let snapshot: TManagedToolBatch;
    try {
      snapshot = structuredClone(frame);
    } catch {
      return rejectAndLatch(conflict('Managed assistant frame cannot be captured'));
    }
    if (failed) return Promise.reject(failure);
    if (closed) return Promise.reject(conflict('Managed turn has ended'));
    if (
      'usage' in snapshot ||
      Object.keys(snapshot.metadata ?? {}).some((key) => isCommittedUsageKey(key))
    )
      return rejectAndLatch(required('Managed frame usage must be emitted as a host event'));
    if (earlierFrameIds.has(snapshot.id))
      return rejectAndLatch(
        conflict('Managed continuation frame reused an earlier turn frame identity'),
      );
    if (snapshot.toolCalls.some((call) => earlierCallIds.has(call.id)))
      return rejectAndLatch(
        conflict('Managed continuation frame reused an earlier turn native call identity'),
      );
    if (signal.aborted)
      return rejectAndLatch(createAbortError('Managed turn interrupted', signal.reason));
    if (active) {
      if (isUniversalValueEqual(active.frame, snapshot))
        return active.promise.then((receipts) => structuredClone(receipts));
      return rejectAndLatch(
        conflict('Another managed assistant frame is still awaiting durable receipts'),
      );
    }
    const prior = settled.get(snapshot.id);
    if (prior) {
      if (!isUniversalValueEqual(prior.frame, snapshot))
        return rejectAndLatch(conflict('Managed assistant frame replay changed'));
      return Promise.resolve(structuredClone(prior.receipts));
    }
    // Claimed at submission: a report the provider sends for this frame afterwards is refused.
    const usage = input.claimFrameUsage(snapshot.id);
    const promise = Promise.resolve()
      .then(() => perform(snapshot, usage))
      .catch((error: unknown) => {
        if (!failed) {
          failed = true;
          failure = error;
        }
        controller.abort(failure);
        throw error;
      })
      .finally(() => {
        active = undefined;
      });
    active = { frame: snapshot, promise };
    return promise;
  };
  return {
    execute,
    assertHealthy: () => {
      if (failed) throw failure;
      if (active) throw required('Managed assistant frame is still awaiting durable receipts');
      signal.throwIfAborted();
    },
    getState: () => state,
    acknowledged: () => ({
      frameIds: [...acknowledgedFrames],
      actionIds: [...acknowledgedActions],
    }),
    close: () => {
      if (closing) return closing;
      closed = true;
      const pending = active?.promise;
      if (pending) {
        if (!failed) {
          failed = true;
          failure = required('Managed turn ended before its tool frame settled');
        }
        controller.abort(failure);
      }
      closing = (async () => {
        if (pending) {
          try {
            await pending;
          } catch {
            // The latched host failure is the turn's outcome.
          }
        }
        if (failed) throw failure;
      })();
      return closing;
    },
  };
}
