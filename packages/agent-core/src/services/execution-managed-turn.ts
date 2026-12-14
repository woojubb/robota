import { createManagedToolExecutor } from './execution-managed-host';
import { startManagedLiveness } from './execution-managed-liveness';
import type { IManagedLiveness } from './execution-managed-liveness';
import { ManagedProtocolError } from '../interfaces/execution-capabilities';
import { resolveContextWindow } from '../context/context-window';
import { assertManagedTurnActive, unavailable } from './execution-managed-run';
import { appendExecutionRecord, managedFailureRecord } from './execution-journal';
import { commitProviderFailure } from './execution-provider-failure';
import { readManagedTurnOutcome, settleManagedTurn } from './execution-managed-settlement';
import type { IManagedTurnFacts } from './execution-managed-settlement';
import { finalizeExecution } from './execution-pipeline';
import { commitAnnounced } from './execution-event-helpers';
import { PROVIDER_CALL_EVENTS } from '../event-service/span-events';
import { buildManagedRequestObservation } from './provider-call-observation';
import { committedUsageMetadata } from './execution-usage';
import { readCallUsage } from '../context/call-cost';
import type { ICommittedUsageMetadata } from './execution-usage';
import { callPluginHook, type TPluginWithHooks } from './plugin-hook-dispatcher';
import type { ToolExecutionService } from './tool-execution-service';
import { ExecutionJournalError } from '../utils/execution-journal-error';
import { ExecutionSuspendedError } from '../utils/execution-suspended-error';
import { createAbortError } from '../utils/abort-classification';
import { randomId } from '../utils/random-id';
import type { TAgentExecutionConfig } from '../interfaces/agent';
import type {
  IRecoverableExecutionJournal,
  TExecutionJournalRecord,
} from '../interfaces/execution-journal';
import type {
  IManagedPreparedTurn,
  IManagedRunProvider,
  TManagedTurnEvent,
  TManagedTurnOutcome,
} from '../interfaces/managed-provider';
import type { ITokenUsageWithPromptCache } from '../interfaces/token-usage';
import type { IToolSchema } from '../interfaces/tool-schema';
import type { ConversationStore } from '../managers/conversation-history-manager';
import type { ILogger } from '../utils/logger';
import type { ExecutionEventEmitter } from './execution-event-emitter';
import type {
  ICoreExecutionResult,
  IExecutionContext,
  IExecutionRoundState,
} from './execution-types';

function invalidCacheCount(value: number | undefined): boolean {
  return value !== undefined && (!Number.isSafeInteger(value) || value < 0);
}

function checkedUsage(value: ITokenUsageWithPromptCache): ITokenUsageWithPromptCache {
  const usage = structuredClone(value);
  if (
    !usage ||
    typeof usage !== 'object' ||
    Array.isArray(usage) ||
    Object.keys(usage).some(
      (key) =>
        ![
          'promptTokens',
          'completionTokens',
          'totalTokens',
          'cacheReadTokens',
          'cacheWriteTokens',
        ].includes(key),
    ) ||
    !Number.isSafeInteger(usage.promptTokens) ||
    usage.promptTokens < 0 ||
    !Number.isSafeInteger(usage.completionTokens) ||
    usage.completionTokens < 0 ||
    !Number.isSafeInteger(usage.totalTokens) ||
    usage.totalTokens !== usage.promptTokens + usage.completionTokens ||
    invalidCacheCount(usage.cacheReadTokens) ||
    invalidCacheCount(usage.cacheWriteTokens) ||
    (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0) > usage.promptTokens
  )
    throw unavailable('Managed provider emitted invalid usage');
  return usage;
}

/** A report counts once it has tokens or names a cache portion; an all-zero one carries nothing. */
function reported(
  usage: ITokenUsageWithPromptCache | undefined,
): ITokenUsageWithPromptCache | undefined {
  return usage !== undefined &&
    (usage.totalTokens > 0 ||
      usage.cacheReadTokens !== undefined ||
      usage.cacheWriteTokens !== undefined)
    ? usage
    : undefined;
}

/** A reply commits only its own native request's usage, by the rule every assistant commit uses. */
function requestUsage(usage: ITokenUsageWithPromptCache | undefined): ICommittedUsageMetadata {
  return committedUsageMetadata(
    usage === undefined ? { provenance: 'absent' } : readCallUsage(usage),
  );
}

/**
 * The middle of a managed turn: the prepared turn's native loop against the host port, from the
 * moment the turn's input and hooks are committed to its final reply. A failure or a cancel leaves
 * as a throw; the turn frame classifies it and answers for it.
 */
export async function runPreparedManagedTurn(input: {
  input: string;
  config: TAgentExecutionConfig;
  context: IExecutionContext;
  provider: IManagedRunProvider;
  turn: IManagedPreparedTurn;
  selected: { provider: string; model: string };
  journal: IRecoverableExecutionJournal;
  store: ConversationStore;
  projectedTools: IToolSchema[];
  roundState: IExecutionRoundState;
  turnMessageId: string | undefined;
  toolExecutionService: ToolExecutionService;
  plugins: TPluginWithHooks[];
  logger: ILogger;
  eventEmitter: ExecutionEventEmitter;
}): Promise<ICoreExecutionResult> {
  const {
    context,
    config,
    provider,
    turn,
    selected,
    journal,
    store,
    projectedTools,
    roundState,
    turnMessageId,
    toolExecutionService,
    plugins,
    logger,
    eventEmitter,
  } = input;
  const conversationId = context.conversationId!;
  const executionId = context.executionId;
  let executor: ReturnType<typeof createManagedToolExecutor> | undefined;
  try {
    context.managedTurn!.assertActive();
    const controller = new AbortController();
    const turnSignal = context.signal!;
    const signal = AbortSignal.any([turnSignal, controller.signal]);
    // Each native request's usage, by the identity of the frame or reply it produced.
    const usageByFrame = new Map<string, ITokenUsageWithPromptCache>();
    // A frame's usage precedes its submission; the executor journals the frame with that report.
    const submittedFrames = new Set<string>();
    const currentExecutor = createManagedToolExecutor({
      journal,
      store,
      conversationId,
      context: { ...context, signal },
      config,
      tools: projectedTools,
      state: roundState,
      deps: { toolExecutionService, plugins, logger, eventEmitter },
      contextWindow: resolveContextWindow(
        config.contextMaxTokens,
        provider,
        config.defaultModel.model,
        context.executionId,
      ),
      claimFrameUsage: (frameId) => {
        submittedFrames.add(frameId);
        return reported(usageByFrame.get(frameId));
      },
      earlierFrameIds: context.managedTurn!.binding.frameIds,
    });
    executor = currentExecutor;
    // Closures write these, so their declared type is the union and no assignment narrows it.
    let hostFailure = undefined as { error: unknown } | undefined;
    let closeFailure = undefined as { error: unknown } | undefined;
    let closed = false;
    let frameSubmitted = false;
    // Started with the run; an event or a frame that the host accepted keeps it from going idle.
    let liveness: IManagedLiveness | undefined;
    const latch = (error: unknown): void => {
      // A frame cut because the port closed is a consequence of closing, which reports its own failure.
      if (closed) return;
      hostFailure ??= { error };
      controller.abort(hostFailure.error);
    };
    const assertOpen = (): void => {
      if (hostFailure) throw hostFailure.error;
      if (closed) throw unavailable('Managed turn has ended');
      context.managedTurn!.assertActive();
      signal.throwIfAborted();
    };
    const emit = async (event: TManagedTurnEvent): Promise<void> => {
      try {
        assertOpen();
        const saved = structuredClone(event);
        if (saved?.kind === 'activity') {
          liveness?.touch();
          return;
        }
        if (!saved || typeof saved.frameId !== 'string' || saved.frameId.length === 0)
          throw unavailable('Managed provider emitted an invalid frame event');
        if (saved.kind === 'thinking-delta' && typeof saved.text === 'string')
          context.onThinkingDelta?.(saved.text);
        else if (saved.kind === 'usage') {
          const value = checkedUsage(saved.usage);
          if (submittedFrames.has(saved.frameId))
            throw unavailable('Managed provider reported usage for a frame it already submitted');
          const previous = usageByFrame.get(saved.frameId);
          if (previous) {
            if (
              previous.promptTokens !== value.promptTokens ||
              previous.completionTokens !== value.completionTokens ||
              previous.totalTokens !== value.totalTokens ||
              previous.cacheReadTokens !== value.cacheReadTokens ||
              previous.cacheWriteTokens !== value.cacheWriteTokens
            )
              throw unavailable('Managed frame usage changed between two reports');
            liveness?.touch();
            return;
          }
          usageByFrame.set(saved.frameId, value);
          if (reported(value) !== undefined) {
            context.onExecutionEvent?.(PROVIDER_CALL_EVENTS.COMPLETED, {
              ...buildManagedRequestObservation({
                executionId,
                conversationId,
                frameId: saved.frameId,
                providerId: provider.name,
                modelId: selected.model,
                usage: value,
              }),
            });
          }
        } else throw unavailable('Managed provider emitted an invalid frame event');
        liveness?.touch();
      } catch (error) {
        latch(error);
        throw error;
      }
    };
    let ran: IManagedTurnFacts['ran'];
    try {
      try {
        await callPluginHook(
          plugins,
          'beforeProviderCall',
          { messages: store.getMessages() },
          logger,
        );
        context.managedTurn!.assertActive();
      } catch (error) {
        // The host's own step before the provider ran is the host's failure.
        latch(error);
        throw error;
      }
      const running = startManagedLiveness({
        idleMs: config.timeout,
        stopWithinMs: provider.stopWithinMs,
        signal,
        onIdle: (idleMs) => latch(new Error(`Managed turn idle timeout after ${idleMs}ms`)),
      });
      liveness = running;
      const run = Promise.resolve(
        turn.run({
          signal,
          emit,
          execute: (frame) => {
            frameSubmitted = true;
            try {
              assertOpen();
              // The frame is in the host's hands until its receipts return or it fails.
              const release = running.hold();
              return currentExecutor
                .execute(frame)
                .catch((error: unknown) => {
                  latch(error);
                  throw error;
                })
                .finally(release);
            } catch (error) {
              latch(error);
              return Promise.reject(error);
            }
          },
        }),
      );
      // A run the host abandoned may still settle; nothing reads it then.
      run.catch(() => {});
      const resolved: unknown = await Promise.race([
        run,
        running.overran.then((): never => {
          // The port closes on the run that would not stop; the first failure the host latched stays the cause.
          hostFailure ??= {
            error: new ManagedProtocolError(
              provider.name,
              `did not settle within ${provider.stopWithinMs}ms of the host's abort`,
            ),
          };
          closed = true;
          throw hostFailure.error;
        }),
      ]);
      ran = { threw: false, outcome: readManagedTurnOutcome(resolved) };
    } catch (error) {
      ran = { threw: true, error };
    } finally {
      closed = true;
      liveness?.dispose();
      try {
        await currentExecutor.close();
      } catch (error) {
        closeFailure = { error };
      }
    }

    // What the host saw, gathered once: the journal as it stands and the identity the outcome names.
    let records: readonly TExecutionJournalRecord[] = [];
    let unreadable: { error: unknown } | undefined;
    try {
      records = await journal.read(executionId);
    } catch (error) {
      unreadable = { error };
    }
    const outcome = ran.threw ? undefined : ran.outcome;
    const named =
      outcome?.kind === 'completed'
        ? outcome.reply.id
        : outcome?.kind === 'interrupted'
          ? outcome.partial?.id
          : outcome?.messageId;
    let inactive: IManagedTurnFacts['inactive'];
    try {
      assertManagedTurnActive(context);
    } catch (error) {
      inactive = { error };
    }
    const persistence =
      [hostFailure, closeFailure].find(
        (failure) => failure?.error instanceof ExecutionJournalError,
      ) ?? unreadable;
    const verdict = settleManagedTurn({
      provider: provider.name,
      ran,
      ...(persistence && { persistenceFailure: persistence }),
      ...(hostFailure && { hostFailure }),
      ...(closeFailure && { closeFailure }),
      ...(turnSignal.aborted && { cancel: { reason: turnSignal.reason as unknown } }),
      frameSubmitted,
      journalEmpty: records.length === 0,
      identityUsed:
        named !== undefined &&
        (store.getMessages().some((message) => message.id === named) ||
          records.some(
            (record) => record.kind === 'managed-frame' && record.response.id === named,
          )),
      ...(inactive && { inactive }),
    });
    if (verdict.kind === 'failed') throw verdict.error;

    const metadata = (id: string) => ({
      executionId,
      providerId: provider.name,
      modelId: selected.model,
      ...requestUsage(reported(usageByFrame.get(id))),
    });
    const settle = (settled: TManagedTurnOutcome['kind'], messageId: string): void =>
      context.managedTurn!.settle({
        executionId,
        outcome: settled,
        messageId,
        ...currentExecutor.acknowledged(),
      });

    if (verdict.kind === 'interrupted') {
      const { partial } = verdict;
      // The turn always keeps a message that says it was cut off, the host's own when no partial was kept.
      const interruptedId = partial?.id ?? randomId();
      const saved = commitAnnounced(store, context, executionId, conversationId, {
        id: interruptedId,
        role: 'assistant',
        content: partial?.content ?? '',
        timestamp: new Date(),
        state: 'interrupted',
        metadata: metadata(interruptedId),
      });
      settle('interrupted', interruptedId);
      await callPluginHook(plugins, 'onMessageAdded', { message: saved }, logger);
      // The turn ends as the person's cancel, whatever the provider called the stop.
      throw createAbortError('Managed turn cancelled', turnSignal.reason);
    }

    if (verdict.kind === 'rejected') {
      const { messageId, sentence, error } = verdict;
      await appendExecutionRecord(
        journal,
        managedFailureRecord({
          executionId,
          providerId: provider.name,
          modelId: selected.model,
          messageId,
        }),
      );
      assertManagedTurnActive(context);
      commitProviderFailure({
        store,
        context,
        executionId,
        conversationId,
        content: sentence,
        messageId,
        event: { executionId, providerId: provider.name, modelId: selected.model },
        messageOnly: { ...requestUsage(reported(usageByFrame.get(messageId))) },
      });
      settle('rejected', messageId);
      await callPluginHook(
        plugins,
        'onMessageAdded',
        { message: store.getMessages().at(-1)! },
        logger,
      );
      throw error;
    }

    const savedFinal = commitAnnounced(store, context, executionId, conversationId, {
      id: verdict.reply.id,
      role: 'assistant',
      content: verdict.reply.content,
      timestamp: new Date(),
      state: 'complete',
      metadata: metadata(verdict.reply.id),
    });
    settle('completed', verdict.reply.id);
    context.onExecutionEvent?.('assistant_message_committed', {
      executionId,
      conversationId,
      round: currentExecutor.getState().currentRound + 1,
      message: savedFinal,
    });
    await callPluginHook(
      plugins,
      'afterProviderCall',
      { messages: store.getMessages(), responseMessage: savedFinal },
      logger,
    );
    await callPluginHook(plugins, 'onMessageAdded', { message: savedFinal }, logger);
    return finalizeExecution(
      input.input,
      store,
      executionId,
      context.startTime,
      currentExecutor.getState(),
      conversationId,
      turnMessageId,
      false,
      context,
      plugins,
      logger,
      eventEmitter,
    );
  } catch (error) {
    if (error instanceof ExecutionSuspendedError)
      throw unavailable('Managed approval waiting requires a verified native continuation');
    throw error;
  } finally {
    // The tools the host ran count for the turn however it ended.
    if (executor) Object.assign(roundState, executor.getState());
  }
}
