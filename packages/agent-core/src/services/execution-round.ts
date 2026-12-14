import { applyToolOutcome } from './execution-tool-outcome';
import { EXECUTION_EVENTS } from './execution-constants';
import { handleContextCapacityBlock } from './execution-round-context';
import {
  computeRoundThinkingContext,
  validateAndExtractResponse,
} from './execution-round-provider';
import {
  createRoundStreamingCallbacks,
  callRoundProviderWithEvents,
} from './execution-round-streaming';
import { executeAndRecordToolCalls } from './execution-round-tools';
import { openModelRoute, routeModel, routeProvider } from './execution-model-route';
import {
  type IResolvedProviderInfo,
  type IExecutionRoundState,
  type IExecutionContext,
  SHORT_PREVIEW_LENGTH,
  LAST_MESSAGES_SLICE,
} from './execution-types';
import { captureExecutionCheckpoint } from './execution-checkpoint';
import { resolveContextWindow } from '../context/context-window';
import * as executionUsage from './execution-usage';
import { callPluginHook } from './plugin-hook-dispatcher';
import { presentMessageOrigins } from './message-origin';
import { randomId } from '../utils/random-id';
import { bindWithOwnerPath } from '../event-service/index';
import { createSystemMessage } from '../managers/conversation-message-factory';

import { PROVIDER_CONTINUATION_METADATA_KEY } from '../interfaces/messages';

import type {
  TAgentExecutionConfig as IAgentConfig,
  TExecutionEventData,
} from '../interfaces/agent';
import type { TMessageState } from '../interfaces/messages';
import type { ConversationStore } from '../managers/conversation-history-manager';

export type { IToolResultsOutcome } from './execution-round-tools';
export {
  computeRoundThinkingContext,
  callProviderWithCache,
  validateAndExtractResponse,
} from './execution-round-provider';
export { executeAndRecordToolCalls } from './execution-round-tools';
export { addToolResultsToHistory } from './execution-round-tool-results';
export {
  CONTEXT_HARD_BLOCK_THRESHOLD,
  type IContextCapacityDecision,
  getContextCapacityDecision,
} from './execution-round-context';

export type { IRoundDependencies } from './execution-round-types';
import type { IRoundDependencies } from './execution-round-types';

export async function executeRound(
  roundState: IExecutionRoundState,
  maxRounds: number,
  conversationStore: ConversationStore,
  conversationId: string,
  executionId: string,
  fullContext: IExecutionContext,
  config: IAgentConfig,
  resolved: IResolvedProviderInfo,
  deps: IRoundDependencies,
): Promise<boolean> {
  const { plugins, logger, eventEmitter, cacheService } = deps;
  const currentRound = roundState.currentRound;
  logger.debug(`[ROUND-${currentRound}] Starting execution round ${currentRound}`, {
    executionId,
    conversationId: fullContext.conversationId,
    round: currentRound,
    maxRounds,
  });
  // Resolved once per round, with the run's identity, for the stop, the tool-result budget and the checkpoint.
  const contextWindow = resolveContextWindow(
    config.contextMaxTokens,
    resolved.provider,
    config.defaultModel.model,
    executionId,
  );
  const conversationMessages = conversationStore.getMessages();
  // The request marks each peer-driven message as a peer's; the stored history is left as sent.
  const requestMessages = presentMessageOrigins(conversationMessages);
  // An EPHEMERAL per-run system block (e.g. per-turn recalled memory) is appended to a
  // DERIVED provider-message array only — it is sent to the model for this call but never written to the
  // conversation store, so it does not persist to history nor rebuild the cached static system prompt.
  const ephemeralSystemContext = fullContext.ephemeralSystemContext;
  const providerMessages =
    ephemeralSystemContext && ephemeralSystemContext.trim().length > 0
      ? [...requestMessages, createSystemMessage(ephemeralSystemContext)]
      : requestMessages;
  const { thinkingNodeId, previousThinkingNodeId } = computeRoundThinkingContext(
    conversationId,
    roundState,
  );

  await callPluginHook(plugins, 'beforeProviderCall', { messages: conversationMessages }, logger);
  logger.debug('Sending messages to AI provider', {
    round: currentRound,
    messageCount: conversationMessages.length,
    lastFewMessages: conversationMessages.slice(LAST_MESSAGES_SLICE).map((m) => ({
      role: m.role,
      content: m.content?.substring(0, SHORT_PREVIEW_LENGTH),
      hasToolCalls: 'toolCalls' in m ? !!m.toolCalls?.length : false,
      toolCallId: 'toolCallId' in m ? m.toolCallId : undefined,
    })),
  });

  eventEmitter.emitWithContext(
    EXECUTION_EVENTS.ASSISTANT_MESSAGE_START,
    {
      parameters: { round: currentRound, messageCount: conversationMessages.length },
      metadata: { round: currentRound, thinkingNodeId },
    },
    () =>
      eventEmitter.buildThinkingOwnerContext(
        conversationId,
        executionId,
        thinkingNodeId,
        previousThinkingNodeId,
      ),
    (ctx) => {
      if (!ctx.ownerType || !ctx.ownerId) {
        throw new Error('[EXECUTION] Missing owner context for thinking event');
      }
      return bindWithOwnerPath(eventEmitter.getBaseEventService(), {
        ownerType: ctx.ownerType,
        ownerId: ctx.ownerId,
        ownerPath: ctx.ownerPath,
      });
    },
  );

  // Pre-send hard-capacity check. Routine compaction is owned by agent-session; this guard is
  // only a last safety stop when the effective context estimate is already near the model limit.
  if (
    handleContextCapacityBlock(
      conversationMessages,
      config,
      roundState,
      conversationStore,
      logger,
      { fullContext, executionId, conversationId },
      contextWindow,
    )
  ) {
    return true;
  }

  if (currentRound > 1) {
    fullContext.onTextDelta?.('\n\n');
  }

  conversationStore.beginAssistant();
  const usageObservationId = executionUsage.createUsageObservationId();

  const { wrappedOnTextDelta, wrappedOnProviderNativeRawPayload, settleStreamingChunkHooks } =
    createRoundStreamingCallbacks(
      fullContext,
      conversationStore,
      executionId,
      currentRound,
      plugins,
      logger,
    );

  const route = openModelRoute(resolved, config.defaultModel.model, executionId);
  const providerCallId = randomId();
  let response: Awaited<ReturnType<typeof callRoundProviderWithEvents>>;
  try {
    response = await callRoundProviderWithEvents(
      providerMessages,
      config,
      resolved,
      cacheService,
      fullContext,
      conversationStore,
      currentRound,
      executionId,
      usageObservationId,
      logger,
      wrappedOnTextDelta,
      wrappedOnProviderNativeRawPayload,
      (error) => void (roundState.providerFailure = error),
      route,
      providerCallId,
      fullContext.executionJournal
        ? captureExecutionCheckpoint(
            conversationMessages,
            roundState,
            fullContext,
            config,
            maxRounds,
            contextWindow,
            deps.toolExecutionService.getLoadedDeferredTools(),
          )
        : undefined,
    );
  } finally {
    // Every streamed chunk's hooks have run before the round goes on or the run settles, whether
    // the call returned, failed or was interrupted.
    await settleStreamingChunkHooks();
  }
  if (response === null) return true;

  let extracted: ReturnType<typeof validateAndExtractResponse>;
  try {
    extracted = validateAndExtractResponse(
      response,
      executionId,
      fullContext.conversationId,
      currentRound,
      logger,
    );
    if (
      extracted.assistantToolCalls.length > 0 &&
      (fullContext.toolChoice ?? config.defaultModel?.toolChoice) === 'none'
    ) {
      throw new Error(
        'Provider returned tool calls despite toolChoice none; no tools were executed.',
      );
    }
  } catch (error) {
    conversationStore.discardPending();
    throw error;
  }
  const { assistantResponse, assistantToolCalls } = extracted;

  await callPluginHook(
    plugins,
    'afterProviderCall',
    { messages: conversationMessages, responseMessage: response },
    logger,
  );
  // The assistant message is observable as it lands, like the user's.
  await callPluginHook(plugins, 'onMessageAdded', { message: response }, logger);

  const responseHasText =
    typeof assistantResponse.content === 'string' && assistantResponse.content.trim().length > 0;
  if (assistantToolCalls.length === 0 && !responseHasText) {
    logger.warn('[ROUND] Provider returned empty assistant response without tool calls', {
      executionId,
      conversationId: fullContext.conversationId,
      round: currentRound,
    });
    conversationStore.discardPending();
    return true;
  }

  const usageMetadata = executionUsage.committedUsageMetadata(
    executionUsage.readCommittedUsage(assistantResponse),
  );
  const inputTokens = usageMetadata.inputTokens ?? 0;

  if (inputTokens > 0) {
    roundState.cumulativeInputTokens = inputTokens;
  }

  for (const tc of assistantToolCalls) {
    conversationStore.appendToolCall(tc);
  }

  const messageState: TMessageState = fullContext.signal?.aborted ? 'interrupted' : 'complete';
  const continuation = assistantResponse.metadata?.[PROVIDER_CONTINUATION_METADATA_KEY];
  conversationStore.commitAssistant(messageState, {
    round: currentRound,
    usageObservationId,
    executionId,
    providerId: routeProvider(route, resolved),
    providerCallId,
    modelId: routeModel(route, resolved.aiProviderInfo.model),
    ...usageMetadata,
    ...(typeof continuation === 'string' && {
      [PROVIDER_CONTINUATION_METADATA_KEY]: continuation,
    }),
  });
  const committedAssistantMessage = conversationStore.getMessages().at(-1);
  fullContext.onExecutionEvent?.('assistant_message_committed', {
    executionId,
    conversationId: fullContext.conversationId,
    round: currentRound,
    message: assistantResponse,
  } as TExecutionEventData);
  if (committedAssistantMessage) {
    fullContext.onExecutionEvent?.('history_mutation', {
      executionId,
      conversationId: fullContext.conversationId,
      round: currentRound,
      mutation: 'append_message',
      index: conversationStore.getMessages().length - 1,
      message: committedAssistantMessage,
    } as TExecutionEventData);
  }
  roundState.runningAssistantCount++;
  roundState.lastTrackedAssistantMessage = assistantResponse;

  if (assistantToolCalls.length === 0) {
    logger.debug(
      `[AGENT-FLOW-CONTROL] Round ${currentRound} completed - no tool calls, execution finished for agent ${fullContext.conversationId}`,
    );
    eventEmitter.emitAssistantMessageComplete(
      assistantResponse,
      executionId,
      currentRound,
      conversationId,
      thinkingNodeId,
      previousThinkingNodeId,
    );
    return true;
  }

  const toolOutcome = await executeAndRecordToolCalls(
    assistantToolCalls,
    conversationStore,
    conversationId,
    executionId,
    currentRound,
    thinkingNodeId,
    previousThinkingNodeId,
    roundState,
    deps,
    config,
    fullContext.signal,
    fullContext.onExecutionEvent,
    fullContext.maxSameToolInputs ?? config.maxSameToolInputs,
    fullContext.traceContext,
    fullContext.executionJournal
      ? { journal: fullContext.executionJournal, parentCallId: providerCallId }
      : undefined,
    fullContext.sessionId,
    contextWindow,
  );

  if (applyToolOutcome(toolOutcome, roundState, logger)) return true;

  logger.debug(`Round ${currentRound} completed for agent ${fullContext.conversationId}`);
  return false;
}
