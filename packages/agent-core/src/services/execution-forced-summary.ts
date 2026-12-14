import { announceAppend } from './execution-event-helpers';
import { commitProviderFailure } from './execution-provider-failure';
import { captureExecutionCheckpoint } from './execution-checkpoint';
import { resolveContextWindow } from '../context/context-window';
import { callProvider } from './provider-call';
import { ExecutionJournalError } from '../utils/execution-journal-error';
import { ExecutionRefusedError } from '../utils/execution-refused-error';
import { PROVIDER_CONTINUATION_METADATA_KEY } from '../interfaces/messages';
import { callProviderWithIdleTimeout } from './execution-round-provider';
import { PROVIDER_FALLBACK_EVENTS } from '../event-service/span-events';
import {
  moveModelRoute,
  openModelRoute,
  routeModel,
  routeProvider,
  type IModelRoute,
} from './execution-model-route';
import { isAbortFailure } from '../utils/abort-classification';
import { randomId } from '../utils/random-id.js';
import { committedUsageMetadata } from './execution-usage';
import { presentMessageOrigins } from './message-origin';
import {
  resolveProviderCallTraceContext,
  withOutboundTraceContext,
} from './execution-trace-context';

import type {
  IExecutionContext,
  IExecutionRoundState,
  IResolvedProviderInfo,
} from './execution-types';
import type {
  TAgentExecutionConfig as IAgentConfig,
  TExecutionEventData,
} from '../interfaces/agent';
import type { IChatOptions } from '../interfaces/provider';
import type { ConversationStore } from '../managers/conversation-history-manager';
import type { ILogger } from '../utils/logger';

const DEFAULT_MAX_EXECUTION_ROUNDS = 10;
const UNLIMITED_EXECUTION_ROUNDS = 0;

/**
 * When max rounds are exhausted without a text response, force one final provider call
 * to generate a summary.
 *
 * Its own file: the loop that decides WHETHER to force a summary and the call that
 * PERFORMS one are separate responsibilities, and this one carries a request assembly, a transport
 * option set and three replay-event emissions of its own.
 */
export async function forceSummaryCall(
  conversationStore: ConversationStore,
  resolved: IResolvedProviderInfo,
  config: IAgentConfig,
  executionId: string,
  roundState: IExecutionRoundState,
  conversationId: string,
  fullContext: IExecutionContext,
  logger: ILogger,
  maxRounds: number = DEFAULT_MAX_EXECUTION_ROUNDS,
  loadedDeferredTools?: string[],
): Promise<void> {
  logger.warn('No final text response — forcing summary call', {
    maxRounds: maxRounds === UNLIMITED_EXECUTION_ROUNDS ? 'unlimited' : maxRounds,
    currentRound: roundState.currentRound,
    conversationId,
  });
  let route: IModelRoute = {};
  let committed = false;
  try {
    const syntheticMsg =
      roundState.forcedSummaryInstruction ??
      'Tool round limit reached. Provide your response based on the information gathered so far. If results are incomplete, let the user know what was covered and what remains — the user can request additional analysis in a follow-up message.';
    // The instruction is a per-call prompt artifact, not conversation. It used to be
    // APPENDED to the store, sent, then taken back out with `clear()` + re-add — a non-append
    // rewrite of an append-only history that no event described, so a replay driven from the
    // session log could not reconstruct the store even in principle. It now only ever exists in the
    // OUTGOING array, the same shape `applyStructuredOutputTransport` uses for the schema
    // instruction. Nothing is added, so nothing has to be removed.
    const summaryMessages = [
      ...presentMessageOrigins(conversationStore.getMessages()),
      {
        id: randomId(),
        role: 'user' as const,
        content: syntheticMsg,
        state: 'complete' as const,
        timestamp: new Date(),
      },
    ];
    const systemMsg = config.systemMessage ?? '';

    const hasSystemMsg = summaryMessages.some(
      (m) => m.role === 'system' && m.content === systemMsg,
    );
    const messagesForProvider =
      systemMsg && !hasSystemMsg
        ? [
            {
              id: randomId(),
              role: 'system' as const,
              content: systemMsg,
              state: 'complete' as const,
              timestamp: new Date(),
            },
            ...summaryMessages,
          ]
        : summaryMessages;

    // This was the one provider call in the turn built by hand -- `{ model, onTextDelta }`,
    // carrying no `signal`, no `effort` and no idle timeout. That was survivable while the streaming
    // path had its own engine; now that the streaming entry awaits the turn when its consumer walks
    // away, an unabortable call here is a hang on the public streaming API. It goes through the same
    // helper every round call goes through, so there is one implementation of "call the provider".
    // Tools stay deliberately absent: this call exists to END the tool loop, not to extend it.
    route = openModelRoute(resolved, resolved.aiProviderInfo.model, executionId);
    const chatOptions: IChatOptions = {
      model: resolved.aiProviderInfo.model,
      effort: config.defaultModel?.effort ?? 'auto',
      // Provider-hosted tools can be enabled by adapter configuration even when no local
      // schemas are passed. A forced summary must remain a text-only terminal call.
      toolChoice: 'none',
      ...(config.defaultModel?.maxTokens !== undefined && {
        maxTokens: config.defaultModel.maxTokens,
      }),
      ...(config.defaultModel?.temperature !== undefined && {
        temperature: config.defaultModel.temperature,
      }),
      ...(fullContext.signal && { signal: fullContext.signal }),
      ...(fullContext.onTextDelta && { onTextDelta: fullContext.onTextDelta }),
      ...(fullContext.onThinkingDelta && { onThinkingDelta: fullContext.onThinkingDelta }),
      executionId,
      onModelFallback: (notice) => {
        moveModelRoute(route, notice);
        fullContext.onExecutionEvent?.(PROVIDER_FALLBACK_EVENTS.SWITCHED, {
          executionId,
          conversationId,
          round: roundState.currentRound,
          fromProvider: notice.from.provider,
          fromModel: notice.from.model,
          toProvider: notice.to.provider,
          toModel: notice.to.model,
          reason: notice.reason,
        } as TExecutionEventData);
        announceRequest();
      },
    };

    // This is a provider call like any other, so it announces itself like one. The SPEC
    // declares `provider_request` REQUIRED, and a replay that cannot see the call the summary came
    // from cannot explain the summary. Emitted with the ASSEMBLED array, for the reason
    // `execution-round-streaming` gives: the request the model received, not the caller's history.
    const announceRequest = (): void => {
      fullContext.onExecutionEvent?.('provider_request', {
        executionId,
        conversationId,
        round: roundState.currentRound,
        provider: routeProvider(route, resolved),
        model: routeModel(route, resolved.aiProviderInfo.model),
        messages: messagesForProvider,
        forcedSummary: true,
      } as TExecutionEventData);
    };
    announceRequest();

    const callId = randomId();
    const forceCall = await callProvider(
      {
        source: { kind: 'summary', round: roundState.currentRound },
        callId,
        executionId,
        conversationId,
        ...(fullContext.signal !== undefined && { signal: fullContext.signal }),
        ...(fullContext.executionJournal && {
          journal: {
            journal: fullContext.executionJournal,
            checkpoint: captureExecutionCheckpoint(
              conversationStore.getMessages(),
              roundState,
              fullContext,
              config,
              maxRounds,
              resolveContextWindow(
                config.contextMaxTokens,
                resolved.provider,
                config.defaultModel.model,
                executionId,
              ),
              loadedDeferredTools,
              'summary',
            ),
          },
        }),
        route: () => ({
          providerId: routeProvider(route, resolved),
          modelId: routeModel(route, resolved.aiProviderInfo.model),
        }),
        ...(fullContext.onExecutionEvent && { emit: fullContext.onExecutionEvent }),
      },
      (call) =>
        callProviderWithIdleTimeout(
          (messages, options) =>
            call.invoke(
              (admittedMessages, admittedOptions) => {
                // The same adapter-invocation boundary as normal rounds; internal retries stay opaque.
                const outbound = resolveProviderCallTraceContext(
                  fullContext.traceContext,
                  resolved.provider,
                  resolved.currentInfo.provider,
                  callId,
                );
                return resolved.provider.chat(
                  admittedMessages,
                  withOutboundTraceContext(admittedOptions, outbound),
                );
              },
              messages,
              options,
            ),
          messagesForProvider,
          chatOptions,
          config.timeout,
          fullContext.awaitProviderSettlement || call.journaled,
        ),
    );
    fullContext.providerCalls?.track(forceCall.settled);
    const forceResponse = forceCall.reply;

    const responseText = typeof forceResponse.content === 'string' ? forceResponse.content : '';
    const committedText =
      responseText || 'Maximum rounds reached. Partial results available in conversation history.';
    // The same rule a round commits by: the continuation key of the provider's metadata and
    // nothing else of it, so the rest of what an adapter attaches never rides on the history.
    const continuation = forceResponse.metadata?.[PROVIDER_CONTINUATION_METADATA_KEY];
    const summaryMetadata = {
      ...(typeof continuation === 'string' && {
        [PROVIDER_CONTINUATION_METADATA_KEY]: continuation,
      }),
      round: roundState.currentRound,
      executionId,
      providerCallId: callId,
      providerId: routeProvider(route, resolved),
      modelId: routeModel(route, resolved.aiProviderInfo.model),
      ...committedUsageMetadata(forceCall.usage),
    };
    conversationStore.addAssistantMessage(committedText, [], summaryMetadata);
    committed = true;
    // The summary is the turn's answer; committing it silently left the last thing the
    // user reads absent from every replay of the conversation.
    fullContext.onExecutionEvent?.('assistant_message_committed', {
      executionId,
      conversationId,
      round: roundState.currentRound,
      message: committedText,
    } as TExecutionEventData);
    announceAppend(conversationStore, fullContext, executionId, conversationId, {
      round: roundState.currentRound,
    });
  } catch (forceErr) {
    if (forceErr instanceof ExecutionJournalError || forceErr instanceof ExecutionRefusedError)
      throw forceErr;
    // The summary is already the turn's answer; only announcing it failed.
    if (committed) {
      logger.warn('Forced summary announcement failed', {
        error: forceErr instanceof Error ? forceErr.message : String(forceErr),
      });
      return;
    }
    // An aborted summary ends the turn the way an aborted round does: the abort propagates and
    // `execute` resolves it as interrupted. Returning here instead reached finalization with no text
    // and no error, which is the `[STRICT-POLICY]` failure again.
    if (isAbortFailure(forceErr, fullContext.signal)) throw forceErr;
    // A failed summary call fails the turn the way a failed round does. It was logged and
    // dropped, which left a result with `success: false` and no error, so the caller received the
    // generic `[STRICT-POLICY]` error instead of the provider's own (status, code, category).
    roundState.providerFailure = forceErr;
    const errMsg = forceErr instanceof Error ? forceErr.message : String(forceErr);
    logger.error('Forced summary call failed', { error: errMsg, round: roundState.currentRound });
    // The same event fields a failed round announces — the session-log codec decodes exactly those;
    // `forcedSummary` rides on the message only, so a reader can tell a failed summary from a failed
    // tool round.
    commitProviderFailure({
      store: conversationStore,
      context: fullContext,
      executionId,
      conversationId,
      content: `Request failed: ${errMsg}`,
      event: {
        round: roundState.currentRound,
        executionId,
        providerId: routeProvider(route, resolved),
        modelId: routeModel(route, resolved.aiProviderInfo.model),
      },
      messageOnly: { forcedSummary: true },
    });
  }
}
