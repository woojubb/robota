import { createManagedToolExecutor } from './execution-managed-host';
import { resolveContextWindow } from '../context/context-window';
import { assertManagedRunPreflight, unavailable } from './execution-managed-run';
import { appendExecutionRecord } from './execution-journal';
import { finalizeExecution } from './execution-pipeline';
import { commitAnnounced } from './execution-event-helpers';
import { PROVIDER_CALL_EVENTS } from '../event-service/span-events';
import { buildManagedRequestObservation } from './provider-call-observation';
import { committedUsageMetadata } from './execution-usage';
import { readCallUsage } from '../context/call-cost';
import type { ICommittedUsageMetadata } from './execution-usage';
import { callPluginHook, type TPluginWithHooks } from './plugin-hook-dispatcher';
import type { ToolExecutionService } from './tool-execution-service';
import { ExecutionRecoveryError } from '../utils/execution-recovery-error';
import { ExecutionSuspendedError } from '../utils/execution-suspended-error';
import { createAbortError, isAbortFailure } from '../utils/abort-classification';
import { ManagedTurnInterruptedError } from '../interfaces/managed-provider';
import type { TAgentExecutionConfig } from '../interfaces/agent';
import type { IRecoverableExecutionJournal } from '../interfaces/execution-journal';
import type {
  IManagedRunProvider,
  IManagedTurnFailure,
  IManagedTurnInput,
  TManagedTurnEvent,
  TManagedTurnResult,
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

function captureFinal(value: TManagedTurnResult): { id: string; content: string; timestamp: Date } {
  let frame: TManagedTurnResult;
  try {
    frame = structuredClone(value);
  } catch {
    throw unavailable('Managed final frame cannot be captured');
  }
  if (
    !frame ||
    typeof frame !== 'object' ||
    Array.isArray(frame) ||
    Object.getPrototypeOf(frame) !== Object.prototype ||
    Object.keys(frame).some(
      (key) => !['id', 'role', 'content', 'timestamp', 'state'].includes(key),
    ) ||
    frame.role !== 'assistant' ||
    typeof frame.id !== 'string' ||
    frame.id.length === 0 ||
    typeof frame.content !== 'string' ||
    frame.content.trim().length === 0 ||
    !(frame.timestamp instanceof Date) ||
    !Number.isFinite(frame.timestamp.getTime()) ||
    frame.state !== 'complete'
  )
    throw unavailable('Managed provider returned an invalid final frame');
  return { id: frame.id, content: frame.content, timestamp: frame.timestamp };
}

/** Read only the provider's own data fields, without invoking accessors or echoing its output. */
function captureTerminalFailure(
  failure: unknown,
): { messageId: string; status: IManagedTurnFailure['status'] } | undefined {
  try {
    if (
      typeof failure !== 'object' ||
      failure === null ||
      Object.getPrototypeOf(failure) !== Object.prototype
    )
      return undefined;
    const fields = Object.getOwnPropertyDescriptors(failure);
    const { kind, messageId: identity, status: reportedStatus } = fields;
    const messageId: unknown = identity?.value;
    const status: unknown = reportedStatus?.value;
    if (
      Reflect.ownKeys(fields).length !== 3 ||
      kind?.enumerable !== true ||
      kind.value !== 'api-rejected' ||
      identity?.enumerable !== true ||
      typeof messageId !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,96}$/u.test(messageId) ||
      reportedStatus?.enumerable !== true ||
      (status !== 400 && status !== 403 && status !== 422)
    )
      return undefined;
    return { messageId, status };
  } catch {
    // A provider object's inspection hooks can fail with arbitrary errors.
    return undefined;
  }
}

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
 * The middle of a managed turn: the provider's native loop against the host port, from the moment
 * the turn's input and hooks are committed to its final reply. A failure or a cancel leaves as a
 * throw; the turn frame classifies it and answers for it.
 */
export async function runManagedTurn(input: {
  input: string;
  config: TAgentExecutionConfig;
  context: IExecutionContext;
  provider: IManagedRunProvider;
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
    let hostFailure: unknown;
    let hostFailed = false;
    let closed = false;
    let attemptedTools = false;
    let attestedFailure: { messageId: string; error: Error } | undefined;
    const latch = (error: unknown): void => {
      if (!hostFailed) {
        hostFailed = true;
        hostFailure = error;
      }
      controller.abort(hostFailure);
    };
    const assertOpen = (): void => {
      if (hostFailed) throw hostFailure;
      if (closed || attestedFailure) throw unavailable('Managed turn has ended');
      context.managedTurn!.assertActive();
      signal.throwIfAborted();
    };
    const emit = async (event: TManagedTurnEvent): Promise<void> => {
      try {
        assertOpen();
        const saved = structuredClone(event);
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
      } catch (error) {
        latch(error);
        throw error;
      }
    };
    const settleFailure = (failure: IManagedTurnFailure): Error => {
      try {
        assertOpen();
        const saved = attemptedTools ? undefined : captureTerminalFailure(failure);
        if (saved === undefined)
          throw unavailable('Managed provider reported an invalid terminal failure');
        const error = new Error(`The native API rejected the request (HTTP ${saved.status}).`);
        attestedFailure = { messageId: saved.messageId, error };
        return error;
      } catch (error) {
        latch(error);
        throw error;
      }
    };
    const providerInput: IManagedTurnInput = structuredClone({
      messages: store.getMessages(),
      tools: projectedTools,
      model: selected.model,
      binding: context.managedTurn!.binding,
      ...(context.managedTurn!.restartPosition === undefined
        ? {}
        : { restartPosition: context.managedTurn!.restartPosition }),
      ...(context.managedTurn!.checkpointNativeRestart === true
        ? { checkpointNativeRestart: true as const }
        : {}),
      options: { executionId },
    });
    let result: TManagedTurnResult | undefined;
    let runFailure: unknown;
    let runFailed = false;
    let closeFailure: unknown;
    let closeFailed = false;
    try {
      await callPluginHook(
        plugins,
        'beforeProviderCall',
        { messages: store.getMessages() },
        logger,
      );
      context.managedTurn!.beforeNativeInput();
      result = await provider.run(providerInput, {
        signal,
        emit,
        ...(provider.continuation === 'live-process' &&
          context.managedTurn!.onSettledFailure && { settleFailure }),
        execute: (frame) => {
          attemptedTools = true;
          try {
            assertOpen();
            return currentExecutor.execute(frame).catch((error: unknown) => {
              latch(error);
              throw error;
            });
          } catch (error) {
            latch(error);
            return Promise.reject(error);
          }
        },
      });
      currentExecutor.assertHealthy();
    } catch (error) {
      runFailure = error;
      runFailed = true;
    } finally {
      closed = true;
      try {
        await currentExecutor.close();
      } catch (error) {
        closeFailure = error;
        closeFailed = true;
      }
    }
    // A cancel the provider stopped without ending its process keeps what the turn did. Anything
    // else that went wrong during the turn is a plain failure and is handled below.
    const wasCancelled = (error: unknown): boolean =>
      error === turnSignal.reason || isAbortFailure(error);
    const interrupted =
      runFailed &&
      runFailure instanceof ManagedTurnInterruptedError &&
      turnSignal.aborted &&
      (!hostFailed || wasCancelled(hostFailure)) &&
      (!closeFailed || wasCancelled(closeFailure));
    if (interrupted) {
      const partial = (runFailure as ManagedTurnInterruptedError).partial;
      if (partial !== undefined && partial.content.trim().length > 0) {
        const committed = await journal.read(executionId);
        if (
          store.getMessages().some((message) => message.id === partial.id) ||
          committed.some(
            (record) => record.kind === 'managed-frame' && record.response.id === partial.id,
          )
        )
          throw new ExecutionRecoveryError(
            'EXECUTION_RECOVERY_CONFLICT',
            'Managed interrupted reply reused a committed message identity',
          );
        const savedPartial = commitAnnounced(store, context, executionId, conversationId, {
          id: partial.id,
          role: 'assistant',
          content: partial.content,
          timestamp: new Date(),
          state: 'interrupted',
          metadata: {
            executionId,
            providerId: provider.name,
            modelId: selected.model,
            ...requestUsage(reported(usageByFrame.get(partial.id))),
          },
        });
        await callPluginHook(plugins, 'onMessageAdded', { message: savedPartial }, logger);
      }
      context.managedTurn!.onInterrupted?.();
      // The turn ends as the person's cancel, whatever the provider called the stop.
      throw createAbortError('Managed turn cancelled', runFailure);
    }
    if (closeFailed) {
      const closeWasAbort =
        typeof closeFailure === 'object' &&
        closeFailure !== null &&
        'name' in closeFailure &&
        closeFailure.name === 'AbortError';
      if (hostFailed && closeWasAbort) throw hostFailure;
      throw closeFailure;
    }
    if (hostFailed) throw hostFailure;
    if (attestedFailure !== undefined) {
      if (!runFailed || runFailure !== attestedFailure.error || attemptedTools)
        throw unavailable('Managed provider did not end with its reported terminal failure');
      currentExecutor.assertHealthy();
      assertManagedRunPreflight(provider, [], context, config);
      const { messageId, error } = attestedFailure;
      const records = await journal.read(executionId);
      assertManagedRunPreflight(provider, [], context, config);
      if (records.length !== 0 || store.getMessages().some((message) => message.id === messageId))
        throw unavailable('Managed terminal failure conflicts with the turn journal or history');
      const recordId = `${executionId}:managed-failure`;
      await appendExecutionRecord(journal, {
        kind: 'managed-failure',
        recordId,
        callId: recordId,
        executionId,
        providerId: provider.name,
        modelId: selected.model,
        messageId,
      });
      assertManagedRunPreflight(provider, [], context, config);
      const message = commitAnnounced(store, context, executionId, conversationId, {
        id: messageId,
        role: 'assistant',
        content: error.message,
        timestamp: new Date(),
        state: 'complete',
        metadata: {
          executionId,
          providerId: provider.name,
          modelId: selected.model,
          managedTurnOutcome: 'settled-failure',
          ...requestUsage(reported(usageByFrame.get(messageId))),
        },
      });
      await callPluginHook(plugins, 'onMessageAdded', { message }, logger);
      context.managedTurn!.onSettledFailure?.(error);
      throw error;
    }
    if (runFailed) throw runFailure;
    assertManagedRunPreflight(provider, [], context, config);
    const final = captureFinal(result!);
    const committed = await journal.read(executionId);
    assertManagedRunPreflight(provider, [], context, config);
    if (
      store.getMessages().some((message) => message.id === final.id) ||
      committed.some((record) => record.kind === 'managed-frame' && record.response.id === final.id)
    )
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_CONFLICT',
        'Managed final frame reused a committed message identity',
      );
    const savedFinal = commitAnnounced(store, context, executionId, conversationId, {
      ...final,
      role: 'assistant',
      state: 'complete',
      metadata: {
        executionId,
        providerId: provider.name,
        modelId: selected.model,
        ...requestUsage(reported(usageByFrame.get(final.id))),
      },
    });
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
