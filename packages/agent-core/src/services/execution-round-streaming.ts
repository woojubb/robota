import { announceAppend, observeExecutionCleanup } from './execution-event-helpers';
import { callPluginHook } from './plugin-hook-dispatcher';
import { createAssistantMessage } from '../managers/conversation-message-factory';
import { callProviderWithCache } from './execution-round-provider';
import { resolveToolChoiceForRound } from './execution-service-helpers';
import { isAbortFailure } from '../utils/abort-classification';
import { randomId } from '../utils/random-id';
import type { IProviderCallSettlement } from './provider-call-usage';
import { resolveProviderCallTraceContext } from './execution-trace-context';
import { PROVIDER_CALL_EVENTS, PROVIDER_FALLBACK_EVENTS } from '../event-service/span-events';
import { moveModelRoute, openModelRoute, routeModel, routeProvider } from './execution-model-route';
import { ExecutionJournalError } from '../utils/execution-journal-error';
import { ExecutionRefusedError } from '../utils/execution-refused-error';
import type { IExecutionRoundCheckpoint } from '../interfaces/execution-journal';

import type { IAssembledProviderRequest } from './execution-round-provider';
import type { IModelRoute } from './execution-model-route';

import type { IExecutionContext, IResolvedProviderInfo } from './execution-types';
import type {
  TAgentExecutionConfig as IAgentConfig,
  TExecutionEventData,
} from '../interfaces/agent';
import type { TUniversalMessage } from '../interfaces/messages';
import type { TProviderNativeRawPayloadCallback } from '../interfaces/provider';
import type { ConversationStore } from '../managers/conversation-history-manager';
import type { ExecutionCacheService } from './cache/execution-cache-service';
import type { ILogger } from '../utils/logger';
import type { TPluginWithHooks } from './plugin-hook-dispatcher';

export interface IRoundStreamingCallbacks {
  wrappedOnTextDelta: (delta: string) => void;
  wrappedOnProviderNativeRawPayload: TProviderNativeRawPayloadCallback;
  /** Resolves once every `onStreamingChunk` hook for this round's deltas has run, in order. */
  settleStreamingChunkHooks: () => Promise<void>;
}

export function createRoundStreamingCallbacks(
  fullContext: IExecutionContext,
  conversationStore: ConversationStore,
  executionId: string,
  currentRound: number,
  plugins: ReadonlyArray<TPluginWithHooks> = [],
  logger?: ILogger,
): IRoundStreamingCallbacks {
  let streamDeltaSequence = 0;
  let providerNativeRawPayloadSequence = 0;
  // A delta arrives in a synchronous callback, so each chunk's hooks are chained after the last
  // one's: plugins see the chunks in the order they streamed, and the round waits for them.
  let streamingChunkHooks: Promise<void> = Promise.resolve();

  const wrappedOnTextDelta = (delta: string): void => {
    fullContext.onExecutionEvent?.('provider_stream_raw_delta', {
      executionId,
      conversationId: fullContext.conversationId,
      round: currentRound,
      sequence: streamDeltaSequence,
      delta,
    } as TExecutionEventData);
    streamDeltaSequence++;
    conversationStore.appendStreaming(delta);
    fullContext.onTextDelta?.(delta);
    if (plugins.length > 0 && logger !== undefined) {
      // The chunk carries only this delta's text; the committed message is the whole reply.
      const chunk = createAssistantMessage(delta);
      streamingChunkHooks = streamingChunkHooks.then(() =>
        callPluginHook(plugins, 'onStreamingChunk', { message: chunk }, logger),
      );
    }
  };

  const wrappedOnProviderNativeRawPayload: TProviderNativeRawPayloadCallback = (event): void => {
    const sequence = event.sequence ?? providerNativeRawPayloadSequence;
    providerNativeRawPayloadSequence = Math.max(providerNativeRawPayloadSequence, sequence + 1);
    fullContext.onExecutionEvent?.('provider_native_raw_payload', {
      executionId,
      conversationId: fullContext.conversationId,
      round: currentRound,
      ...event,
      sequence,
    } as TExecutionEventData);
  };

  return {
    wrappedOnTextDelta,
    wrappedOnProviderNativeRawPayload,
    settleStreamingChunkHooks: () => streamingChunkHooks,
  };
}

/** Call the provider with event emissions. Returns null if round should break; throws on abort. */
export async function callRoundProviderWithEvents(
  conversationMessages: TUniversalMessage[],
  config: IAgentConfig,
  resolved: IResolvedProviderInfo,
  cacheService: ExecutionCacheService | undefined,
  fullContext: IExecutionContext,
  conversationStore: ConversationStore,
  currentRound: number,
  executionId: string,
  usageObservationId: string,
  logger: ILogger,
  wrappedOnTextDelta: (delta: string) => void,
  wrappedOnProviderNativeRawPayload: TProviderNativeRawPayloadCallback,
  onProviderFailure?: (error: unknown) => void,
  /** Where the request is actually answered; read by the caller to attribute the committed reply. */
  route: IModelRoute = openModelRoute(resolved, config.defaultModel.model, executionId),
  callId: string = randomId(),
  checkpoint?: IExecutionRoundCheckpoint,
): Promise<TUniversalMessage | null> {
  const startedAtMs = Date.now();
  const dispatch: {
    disposition: 'invoked' | 'cache-hit' | 'preflight-refused';
    model?: string;
    startedAtMs?: number;
  } = {
    disposition: 'preflight-refused',
  };
  let settlement: IProviderCallSettlement | undefined;
  let journalFailure: ExecutionJournalError | ExecutionRefusedError | undefined;
  let outcome: 'success' | 'failure' | 'interrupted' = 'failure';
  let assembled: IAssembledProviderRequest | undefined;
  const announceRequest = (request: IAssembledProviderRequest): void => {
    fullContext.onExecutionEvent?.('provider_request', {
      executionId,
      conversationId: fullContext.conversationId,
      round: currentRound,
      provider: routeProvider(route, resolved),
      model: routeModel(route, config.defaultModel.model),
      effort: request.options.effort,
      messages: request.messages,
      tools: request.options.tools,
    } as TExecutionEventData);
  };
  try {
    const response = await callProviderWithCache(
      conversationMessages,
      config,
      resolved,
      cacheService,
      {
        signal: fullContext.signal,
        onTextDelta: wrappedOnTextDelta,
        // Reasoning text goes to the caller only: it is not the reply, so it stays out of the
        // conversation store, the plugin streaming hooks and the raw-delta replay events.
        ...(fullContext.onThinkingDelta && { onThinkingDelta: fullContext.onThinkingDelta }),
        onProviderNativeRawPayload: wrappedOnProviderNativeRawPayload,
        // Run-scoped model option overrides win over defaultModel.
        ...(fullContext.maxTokens !== undefined && { maxTokens: fullContext.maxTokens }),
        ...(fullContext.temperature !== undefined && { temperature: fullContext.temperature }),
        ...(fullContext.withholdHostedTools === true && {
          nativeWebTools: { webSearch: false, webFetch: false },
        }),
        executionId,
        // The same request, now sent to another model: it is announced again under that model's
        // name, so the replay channel and every usage record name the model that answered.
        onModelFallback: (notice) => {
          moveModelRoute(route, notice);
          dispatch.model = notice.to.model;
          fullContext.onExecutionEvent?.(PROVIDER_FALLBACK_EVENTS.SWITCHED, {
            executionId,
            conversationId: fullContext.conversationId,
            round: currentRound,
            fromProvider: notice.from.provider,
            fromModel: notice.from.model,
            toProvider: notice.to.provider,
            toModel: notice.to.model,
            reason: notice.reason,
          } as TExecutionEventData);
          if (assembled !== undefined) announceRequest(assembled);
        },
        // Forcing directives apply to round 1 only — later rounds revert to 'auto' so the
        // model can consume tool results and finish (resolved against run-then-default).
        ...(() => {
          const effectiveToolChoice = resolveToolChoiceForRound(
            fullContext.toolChoice ?? config.defaultModel.toolChoice,
            currentRound,
          );
          return effectiveToolChoice !== undefined ? { toolChoice: effectiveToolChoice } : {};
        })(),
      },
      // Emitted from here, not before the call, so the replay channel records the request as
      // ASSEMBLED. The structured-output guard can add a system instruction that
      // `conversationMessages` does not contain, and a `provider_request` logging the caller's own
      // array would describe a request that was never sent — `agent-session/docs/SPEC.md` promises
      // this event carries the request envelope, and a replay has to be able to reproduce it.
      // The same rule holds for `tools`: the wire carries the residency projection and
      // whatever the model-capability guard removed, so the envelope logs the options as sent, not
      // the registry the round was assembled from.
      (request) => {
        assembled = request;
        announceRequest(request);
        // Which transport actually carried the schema. The OUTCOME, not the resolution —
        // "the table declares json_schema" describes a catalog, while "the schema was sent as a
        // parameter, so no prompt statement was needed" explains the result the caller is holding.
        const structured = request.structuredOutput;
        if (structured !== undefined) {
          fullContext.onExecutionEvent?.('structured_output_transport', {
            executionId,
            conversationId: fullContext.conversationId,
            round: currentRound,
            provider: resolved.currentInfo.provider,
            model: config.defaultModel.model,
            mechanism: structured.capability.mechanism,
            provenance: structured.capability.provenance,
            sent: structured.sent,
            schemaInPrompt: structured.schemaInPrompt,
            ...(structured.capability.reason !== undefined && {
              reason: structured.capability.reason,
            }),
          } as TExecutionEventData);
        }
      },
      fullContext.awaitProviderSettlement,
      (actualDisposition, model) => {
        dispatch.disposition = actualDisposition;
        dispatch.model = routeModel(route, model);
        if (actualDisposition === 'invoked') dispatch.startedAtMs = Date.now();
      },
      () =>
        resolveProviderCallTraceContext(
          fullContext.traceContext,
          resolved.provider,
          resolved.currentInfo.provider,
          callId,
        ),
      route,
      fullContext.executionJournal
        ? {
            journal: fullContext.executionJournal,
            executionId,
            callId,
            checkpoint,
            route: () => ({
              providerId: routeProvider(route, resolved),
              modelId: routeModel(route, config.defaultModel.model),
            }),
          }
        : undefined,
      (settled) => { settlement = settled; },
    );
    // A provider that returned assembled text without streaming any of it still owes the
    // caller its deltas — `IChatOptions.onTextDelta`'s contract is what such a provider is violating,
    // and `run(onTextDelta)` against one emitted nothing at all before this. Routing the assembled
    // text through the SAME wrapper means both entry points get it, rather than the streaming entry
    // special-casing it and becoming a second implementation on day one.
    //
    // Emitted BEFORE the response events on purpose: every real streaming round delivers its deltas
    // ahead of the normalized response, and a replay consumer folding deltas until that arrives would
    // otherwise attribute this one to the next round.
    //
    // Stated as the TAIL rather than as "emitted nothing", because history commits the delta buffer
    // and not the returned message: a provider whose deltas stop short of its own assembled text
    // truncates the committed assistant message, silently. The no-delta case is that same bug with
    // an empty buffer. When the buffer is not a prefix of the assembled text the provider has
    // contradicted itself; that is not repaired here by guessing, but it is not passed over in
    // silence either.
    if (typeof response.content === 'string' && response.content.length > 0) {
      const streamed = conversationStore.getPendingContent();
      if (response.content.startsWith(streamed)) {
        const tail = response.content.slice(streamed.length);
        if (tail.length > 0) {
          wrappedOnTextDelta(tail);
        }
      } else {
        logger.warn(
          'Provider deltas are not a prefix of its assembled message — committing the streamed text',
          {
            conversationId: fullContext.conversationId,
            round: currentRound,
            streamedLength: streamed.length,
            assembledLength: response.content.length,
          },
        );
      }
    }
    fullContext.onExecutionEvent?.('provider_response_raw', {
      executionId,
      conversationId: fullContext.conversationId,
      round: currentRound,
      effort: config.defaultModel?.effort ?? 'high',
      response,
      responseKind: 'provider-normalized-message',
    } as TExecutionEventData);
    fullContext.onExecutionEvent?.('provider_response_normalized', {
      executionId,
      conversationId: fullContext.conversationId,
      round: currentRound,
      response,
      toolCallsCount:
        response.role === 'assistant' && Array.isArray(response.toolCalls)
          ? response.toolCalls.length
          : 0,
    } as TExecutionEventData);
    outcome = 'success';
    return response;
  } catch (providerError) {
    if (
      providerError instanceof ExecutionJournalError ||
      providerError instanceof ExecutionRefusedError
    ) {
      journalFailure = providerError;
      conversationStore.discardPending();
      throw providerError;
    }
    // allow-fallback: provider errors terminate the round, not the process
    //
    // Classified from the SIGNAL this round was given and from the error's own name, never
    // from its prose. The substring test that stood here committed the round as `interrupted` for
    // any provider failure whose message happened to contain "abort".
    if (isAbortFailure(providerError, fullContext.signal)) {
      outcome = 'interrupted';
      conversationStore.commitAssistant('interrupted', {
        round: currentRound,
        usageObservationId,
        executionId,
        providerId: routeProvider(route, resolved),
        modelId: routeModel(route, resolved.aiProviderInfo.model),
      });
      throw providerError;
    }
    conversationStore.discardPending();
    // The message below is DISPLAY, not the failure's representation. The thrown value
    // itself is handed out so the final result can carry it with class, code, category, stack and
    // cause intact — rebuilding it from this prose is the round trip that destroyed all of them.
    onProviderFailure?.(providerError);
    const errMsg = providerError instanceof Error ? providerError.message : String(providerError);
    logger.error('[ROUND] Provider call failed', { error: errMsg, round: currentRound });
    conversationStore.addAssistantMessage(`Request failed: ${errMsg}`, [], {
      round: currentRound,
      usageObservationId,
      executionId,
      providerId: routeProvider(route, resolved),
      modelId: routeModel(route, resolved.aiProviderInfo.model),
      providerError: true,
    });
    // Announced like every other append. A failed turn is precisely when a reader goes to
    // the session log, and this record was the one message the log never contained.
    announceAppend(conversationStore, fullContext, executionId, fullContext.conversationId, {
      round: currentRound,
      usageObservationId,
      executionId,
      providerId: routeProvider(route, resolved),
      modelId: routeModel(route, resolved.aiProviderInfo.model),
      providerError: true,
    });
    return null;
  } finally {
    const usage = settlement?.usage ?? { provenance: 'absent' as const };
    // A single content-free lifecycle observation per attempted provider round. This is emitted
    // even when the provider fails or the turn is interrupted; it contains no request/response.
    observeExecutionCleanup(() => {
      fullContext.onExecutionEvent?.(PROVIDER_CALL_EVENTS.COMPLETED, {
        executionId,
        conversationId: fullContext.conversationId,
        round: currentRound,
        startedAt: new Date(dispatch.startedAtMs ?? startedAtMs).toISOString(),
        endedAt: new Date(Math.max(Date.now(), dispatch.startedAtMs ?? startedAtMs)).toISOString(),
        outcome,
        callId,
        disposition: dispatch.disposition,
        ...(dispatch.disposition === 'invoked' && {
          providerId: routeProvider(route, resolved),
          ...(dispatch.model !== undefined && { modelId: dispatch.model }),
          ...(settlement?.providerRequestId !== undefined && {
            providerRequestId: settlement.providerRequestId,
          }),
        }),
        usageProvenance: usage.provenance,
        ...('promptTokens' in usage &&
          usage.promptTokens !== undefined && {
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
            totalTokens: usage.totalTokens,
            ...(usage.billedCostUsd !== undefined && { billedCostUsd: usage.billedCostUsd }),
            ...(usage.estimatedCostUsd !== undefined && { estimatedCostUsd: usage.estimatedCostUsd }),
            ...(usage.cacheReadTokens !== undefined && { cacheReadTokens: usage.cacheReadTokens }),
            ...(usage.cacheWriteTokens !== undefined && {
              cacheWriteTokens: usage.cacheWriteTokens,
            }),
          }),
      } as TExecutionEventData);
    }, journalFailure);
  }
}
