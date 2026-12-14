/**
 * The one function through which a provider call is made.
 *
 * A call has one lifecycle wherever it comes from: a round of a run, the forced summary, or a side
 * call (a title, an advice request, a permission verdict, a compaction). It is journaled before it
 * is dispatched, its usage and charge are captured as the adapter settled them, and exactly one
 * observation of it is delivered once its cost is final. Callers decide what to ask and what to do
 * with the reply; they never price or record a call themselves.
 */

import { PROVIDER_CALL_EVENTS } from '../event-service/span-events';
import { appendExecutionRecord } from './execution-journal';
import { observeExecutionCleanup } from './execution-event-helpers';
import { buildProviderCallObservation } from './provider-call-observation';
import { captureProviderCallSettlement } from './provider-call-usage';
import { isAbortFailure } from '../utils/abort-classification';
import { ExecutionJournalError } from '../utils/execution-journal-error';
import { ExecutionRefusedError } from '../utils/execution-refused-error';
import { randomId } from '../utils/random-id.js';

import type { TExecutionEventCallback, TExecutionEventData } from '../interfaces/agent';
import type {
  IExecutionJournal,
  IExecutionRoundCheckpoint,
  TJournalModelOptions,
} from '../interfaces/execution-journal';
import type { TUniversalMessage } from '../interfaces/messages';
import type { TProviderCallSource } from '../interfaces/provider-call-observation';
import type { IChatOptions } from '../interfaces/provider';
import type { IProviderCallSettlement } from './provider-call-usage';

/** What the adapter is asked to do once the call is admitted. */
export type TProviderChat = (
  messages: TUniversalMessage[],
  options: IChatOptions,
) => Promise<TUniversalMessage>;

/** Where the call is now: the route it was dispatched on, which a fallback may have moved. */
export type TProviderCallRoute = (dispatchedModel?: string) => {
  providerId: string;
  /** Absent when the call names no model and the reply did not say which answered. */
  modelId?: string;
};

/** Who the call is, where it came from and where its observation goes. */
export interface IProviderCall {
  readonly source: TProviderCallSource;
  /** Unique to the call; minted when absent. */
  readonly callId?: string;
  readonly executionId?: string;
  readonly conversationId?: string;
  /** The cancellation the call was made under; it decides whether an error is an interruption. */
  readonly signal?: AbortSignal;
  /** Named, the call is written to the journal before dispatch and after its reply. */
  readonly journal?: {
    readonly journal: IExecutionJournal;
    readonly checkpoint?: IExecutionRoundCheckpoint;
  };
  readonly route: TProviderCallRoute;
  /** Receives the `provider_call_completed` event; absent, the observation is built and dropped. */
  readonly emit?: TExecutionEventCallback;
}

/** What an attempt can do within one call. */
export interface IProviderCallScope {
  /** Whether the call is journaled, which makes the caller wait for the adapter to settle. */
  readonly journaled: boolean;
  /** The adapter invocation: journaled, dispatched, and its settlement captured. */
  invoke(
    chat: TProviderChat,
    messages: TUniversalMessage[],
    options: IChatOptions,
  ): Promise<TUniversalMessage>;
  /** The reply came from the response cache; no adapter was invoked. */
  answeredFromCache(response: TUniversalMessage): Promise<void>;
}

/**
 * The scope of a caller that makes no call of its own to observe: the adapter is invoked as it is
 * and nothing is journaled or reported. The response-cache helper takes it when it is exercised
 * on its own.
 */
export const directProviderScope: IProviderCallScope = {
  journaled: false,
  invoke: (chat, messages, options) => chat(messages, options),
  async answeredFromCache() {},
};

/** Deliberately projects data fields so local callbacks and transport secrets cannot enter the journal. */
function modelOptions(options: IChatOptions): TJournalModelOptions {
  return {
    ...(options.model !== undefined && { model: options.model }),
    ...(options.tools !== undefined && { tools: options.tools }),
    ...(options.maxTokens !== undefined && { maxTokens: options.maxTokens }),
    ...(options.temperature !== undefined && { temperature: options.temperature }),
    ...(options.effort !== undefined && { effort: options.effort }),
    ...(options.toolChoice !== undefined && { toolChoice: options.toolChoice }),
    ...(options.nativeWebTools !== undefined && { nativeWebTools: options.nativeWebTools }),
    ...(options.responseFormat !== undefined && { responseFormat: options.responseFormat }),
  };
}

interface IDispatchState {
  disposition: 'invoked' | 'cache-hit' | 'preflight-refused';
  model?: string;
  startedAtMs?: number;
  settlement?: IProviderCallSettlement;
}

/** The route a journal record names; a journaled call is always sent to a named model. */
function journalRoute(route: TProviderCallRoute): { providerId: string; modelId: string } {
  const { providerId, modelId } = route();
  if (modelId === undefined)
    throw new Error('A journaled provider call needs the model it is sent to');
  return { providerId, modelId };
}

async function invokeJournaled(
  chat: TProviderChat,
  messages: TUniversalMessage[],
  options: IChatOptions,
  journal: NonNullable<IProviderCall['journal']> | undefined,
  identity: { executionId: string | undefined; callId: string },
  route: TProviderCallRoute,
  state: IDispatchState,
): Promise<TUniversalMessage> {
  const dispatch: TProviderChat = (admittedMessages, admittedOptions) => {
    // Invocation of the provider SDK adapter, not proof of a network attempt within that adapter.
    state.disposition = 'invoked';
    state.startedAtMs = Date.now();
    state.model = admittedOptions.model;
    return chat(admittedMessages, admittedOptions);
  };
  const settle = (response: TUniversalMessage): TUniversalMessage => {
    // The adapter settled before the journal and caller guards determine the call's outcome.
    state.settlement = captureProviderCallSettlement(response);
    return response;
  };
  if (!journal) return dispatch(messages, options).then(settle);
  const { executionId, callId } = identity;
  if (executionId === undefined)
    throw new Error('A journaled provider call needs the execution it belongs to');
  await appendExecutionRecord(journal.journal, {
    kind: 'model-request',
    recordId: `${callId}:request`,
    executionId,
    callId,
    ...journalRoute(route),
    messages,
    options: modelOptions(options),
    ...(journal.checkpoint && { checkpoint: journal.checkpoint }),
  });
  options.signal?.throwIfAborted();
  let response: TUniversalMessage;
  try {
    response = await dispatch(messages, options);
  } catch (error) {
    await appendExecutionRecord(journal.journal, {
      kind: 'model-failure',
      recordId: `${callId}:failure`,
      executionId,
      callId,
      ...journalRoute(route),
      error: {
        name: error instanceof Error ? error.name : 'Error',
        message: error instanceof Error ? error.message : String(error),
      },
    });
    throw error;
  }
  settle(response);
  // This records a settled response even if cancellation arrived while the provider was running.
  await appendExecutionRecord(journal.journal, {
    kind: 'model-response',
    recordId: `${callId}:response`,
    executionId,
    callId,
    ...journalRoute(route),
    response,
  });
  return response;
}

/**
 * Make one provider call. `attempt` does the work with the scope it is given and returns the reply;
 * everything that is the same for every call happens here: the journal records, the settlement the
 * adapter attested, how the call ended, and the single `provider_call_completed` observation, which
 * is delivered even when the call failed, was interrupted or never reached the adapter.
 */
export async function callProvider(
  call: IProviderCall,
  attempt: (scope: IProviderCallScope) => Promise<TUniversalMessage>,
): Promise<TUniversalMessage> {
  const callId = call.callId ?? randomId();
  const startedAtMs = Date.now();
  const state: IDispatchState = { disposition: 'preflight-refused' };
  let journalFailure: ExecutionJournalError | ExecutionRefusedError | undefined;
  let outcome: 'success' | 'failure' | 'interrupted' = 'failure';
  const scope: IProviderCallScope = {
    journaled: call.journal !== undefined,
    invoke: (chat, messages, options) =>
      invokeJournaled(
        chat,
        messages,
        options,
        call.journal,
        { executionId: call.executionId, callId },
        call.route,
        state,
      ),
    async answeredFromCache(response) {
      state.disposition = 'cache-hit';
      if (call.journal === undefined) return;
      if (call.executionId === undefined)
        throw new Error('A journaled provider call needs the execution it belongs to');
      await appendExecutionRecord(call.journal.journal, {
        kind: 'model-cache-hit',
        checkpoint: call.journal.checkpoint,
        recordId: `${callId}:cache`,
        executionId: call.executionId,
        callId,
        ...journalRoute(call.route),
        response,
      });
    },
  };
  try {
    const response = await attempt(scope);
    outcome = 'success';
    return response;
  } catch (error) {
    if (error instanceof ExecutionJournalError || error instanceof ExecutionRefusedError)
      journalFailure = error;
    else if (isAbortFailure(error, call.signal)) outcome = 'interrupted';
    throw error;
  } finally {
    observeExecutionCleanup(() => {
      const route = state.disposition === 'invoked' ? call.route(state.model) : undefined;
      call.emit?.(PROVIDER_CALL_EVENTS.COMPLETED, {
        ...buildProviderCallObservation({
          callId,
          ...(call.executionId !== undefined && { executionId: call.executionId }),
          ...(call.conversationId !== undefined && { conversationId: call.conversationId }),
          source: call.source,
          startedAtMs: state.startedAtMs ?? startedAtMs,
          endedAtMs: Date.now(),
          outcome,
          disposition: state.disposition,
          ...(route !== undefined && {
            providerId: route.providerId,
            ...(route.modelId !== undefined && { modelId: route.modelId }),
          }),
          ...(state.settlement !== undefined && { settlement: state.settlement }),
        }),
      } as TExecutionEventData);
    }, journalFailure);
  }
}
