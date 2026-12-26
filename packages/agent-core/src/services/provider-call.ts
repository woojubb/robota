/**
 * The one function through which a provider call is made.
 *
 * A call has one lifecycle wherever it comes from: a round of a run, the forced summary, or a side
 * call (a title, an advice request, a permission verdict, a compaction). It is journaled before it
 * is dispatched, its usage and cost are what the adapter stated through `onSettlement`, and exactly
 * one observation of it is delivered once its cost is final. Callers decide what to ask and what to
 * do with the reply; they never price or record a call themselves.
 *
 * A cost the adapter states as pending does not hold the reply: the call returns, and its owner
 * joins {@link IProviderCallResult.settled} before it takes anything else on.
 */

import { PROVIDER_CALL_EVENTS } from '../event-service/span-events';
import { appendExecutionRecord } from './execution-journal';
import { observeExecutionCleanup } from './execution-event-helpers';
import { readCallUsage } from '../context/call-cost';
import { buildProviderCallObservation, readStatedCost } from './provider-call-observation';
import { withCommittedUsage } from './execution-usage';
import { isAbortFailure } from '../utils/abort-classification';
import { ExecutionJournalError } from '../utils/execution-journal-error';
import { ExecutionRefusedError } from '../utils/execution-refused-error';
import { prioritizeExecutionError } from '../utils/execution-control-error';
import { randomId } from '../utils/random-id.js';
import { LONGEST_TIMER_MS } from '../utils/timer-limit.js';

import type { TExecutionEventCallback, TExecutionEventData } from '../interfaces/agent';
import type {
  IExecutionJournal,
  IExecutionRoundCheckpoint,
  TJournalModelOptions,
} from '../interfaces/execution-journal';
import type { TUniversalMessage } from '../interfaces/messages';
import type { TProviderCallSource } from '../interfaces/provider-call-observation';
import type { IChatOptions } from '../interfaces/provider';
import type {
  IPendingProviderCallCost,
  IProviderCallStatement,
  TProviderCallCost,
  TProviderCallUsage,
} from '../interfaces/provider-settlement';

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
  /** What the adapter stated for the request it answered; a later statement replaces an earlier one. */
  statement?: IProviderCallStatement;
  /** The usage core read from the statement, committed onto the reply. */
  usage?: TProviderCallUsage;
  /** Whether the reply is on the journal, which is what a charge record refers to. */
  responseJournaled: boolean;
}

const UNAVAILABLE: TProviderCallCost = { status: 'unknown', reason: 'charge-unavailable' };

/** The cost an adapter stated as a value: a well-formed cost, else an unavailable charge. */
function statedCost(stated: TProviderCallCost | undefined): TProviderCallCost {
  if (stated === undefined) return { status: 'unknown', reason: 'not-reported' };
  return readStatedCost(stated) ?? UNAVAILABLE;
}

/**
 * Wait for a pending charge, but never past its bound or the call's cancellation. A charge that
 * fails, is malformed, or has not arrived by then is an unavailable one; this never rejects.
 */
function settlePendingCost(
  stated: IPendingProviderCallCost,
  signal: AbortSignal | undefined,
): Promise<TProviderCallCost> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const finish = (cost: TProviderCallCost): void => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', cancelled);
      resolve(cost);
    };
    const cancelled = (): void => finish(UNAVAILABLE);
    if (signal?.aborted) return finish(UNAVAILABLE);
    signal?.addEventListener('abort', cancelled, { once: true });
    // Bounded and not refused: this never rejects, and the answer the charge belongs to has arrived.
    const withinMs = stated.withinMs > 0 ? Math.min(stated.withinMs, LONGEST_TIMER_MS) : 0;
    timer = setTimeout(cancelled, withinMs);
    try {
      Promise.resolve(stated.pending).then(
        (cost) => finish(readStatedCost(cost) ?? UNAVAILABLE),
        () => finish(UNAVAILABLE),
      );
    } catch {
      // allow-fallback: a pending charge that cannot even be awaited is an unavailable charge
      finish(UNAVAILABLE);
    }
  });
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
    state.statement = undefined;
    return chat(admittedMessages, {
      ...admittedOptions,
      onSettlement: (statement) => {
        state.statement = statement;
      },
    });
  };
  // What the adapter stated is read once, and is the only usage the reply goes on to carry.
  const settle = (response: TUniversalMessage): TUniversalMessage => {
    state.usage = readCallUsage(state.statement?.usage);
    return withCommittedUsage(response, state.usage);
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
  const committed = settle(response);
  // This records a settled response even if cancellation arrived while the provider was running.
  await appendExecutionRecord(journal.journal, {
    kind: 'model-response',
    recordId: `${callId}:response`,
    executionId,
    callId,
    ...journalRoute(route),
    response: committed,
  });
  state.responseJournaled = true;
  return committed;
}

/** What a finished call hands back. */
export interface IProviderCallResult {
  /** The reply as it is committed: it carries the canonical usage metadata the engine wrote. */
  readonly reply: TUniversalMessage;
  /** Known when the reply returns; only the cost may follow. */
  readonly usage: TProviderCallUsage;
  /**
   * Resolves once the call's cost is final and its observation was handed over. It is already
   * settled for a call whose cost the adapter stated outright. The owner of the call joins it; it
   * rejects only when recording the charge, or delivering the observation, failed.
   */
  readonly settled: Promise<void>;
}

/**
 * Make one provider call. `attempt` does the work with the scope it is given and returns the reply;
 * everything that is the same for every call happens here: the journal records, the statement the
 * adapter made, how the call ended, and the single `provider_call_completed` observation, which is
 * delivered even when the call failed, was interrupted or never reached the adapter.
 *
 * Order for a call that answered: the reply is journaled as `model-response`, then its cost is
 * final (stated outright, or after the pending charge settled or ran out of time), then the
 * `model-charge` record is written, then the observation is delivered.
 */
export async function callProvider(
  call: IProviderCall,
  attempt: (scope: IProviderCallScope) => Promise<TUniversalMessage>,
): Promise<IProviderCallResult> {
  const callId = call.callId ?? randomId();
  const startedAtMs = Date.now();
  const state: IDispatchState = { disposition: 'preflight-refused', responseJournaled: false };
  let journalFailure: ExecutionJournalError | ExecutionRefusedError | undefined;
  let outcome: 'success' | 'failure' | 'interrupted' = 'failure';
  let finalCost: TProviderCallCost | undefined;
  let observed = false;
  let deferred = false;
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
  /** Deliver the one observation; the cost is the call's final one. */
  const observe = (): void => {
    if (observed) return;
    observed = true;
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
        ...(state.usage !== undefined && { usage: state.usage }),
        ...(finalCost !== undefined && { cost: finalCost }),
        ...(state.statement?.requestId !== undefined && { requestId: state.statement.requestId }),
      }),
    } as TExecutionEventData);
  };
  /** The charge a call that answered leaves on the journal, once its cost is final. */
  const recordCharge = async (): Promise<void> => {
    if (call.journal === undefined || !state.responseJournaled || finalCost === undefined) return;
    if (call.executionId === undefined)
      throw new Error('A journaled provider call needs the execution it belongs to');
    await appendExecutionRecord(call.journal.journal, {
      kind: 'model-charge',
      recordId: `${callId}:charge`,
      executionId: call.executionId,
      callId,
      ...journalRoute(call.route),
      cost: finalCost,
    });
  };
  try {
    const reply = await attempt(scope);
    outcome = 'success';
    const usage = state.usage ?? ({ provenance: 'absent' } as const);
    if (state.disposition !== 'invoked') return { reply, usage, settled: Promise.resolve() };
    const stated = state.statement?.cost;
    if (stated !== undefined && 'pending' in stated) {
      deferred = true;
      const settled = (async (): Promise<void> => {
        finalCost = await settlePendingCost(stated, call.signal);
        let failure: { readonly error: unknown } | undefined;
        try {
          await recordCharge();
        } catch (error) {
          failure = { error };
        }
        try {
          observe();
        } catch (error) {
          failure ??= { error };
        }
        if (failure !== undefined) throw failure.error;
      })();
      // A caller that never joins it must not turn a failed delivery into an unhandled rejection.
      settled.catch(() => undefined);
      return { reply, usage, settled };
    }
    finalCost = statedCost(stated);
    await recordCharge();
    return { reply, usage, settled: Promise.resolve() };
  } catch (error) {
    outcome = 'failure';
    if (error instanceof ExecutionJournalError || error instanceof ExecutionRefusedError)
      journalFailure = error;
    else if (isAbortFailure(error, call.signal)) outcome = 'interrupted';
    // A reply that was journaled is charged however the call ended, so the ledger of whoever reads
    // the journal can settle it. A pending charge cannot be awaited now that the call is ending.
    if (state.disposition === 'invoked' && state.responseJournaled && finalCost === undefined) {
      const stated = state.statement?.cost;
      finalCost = stated !== undefined && 'pending' in stated ? UNAVAILABLE : statedCost(stated);
      try {
        await recordCharge();
      } catch (chargeError) {
        const selected = prioritizeExecutionError(error, chargeError);
        if (selected instanceof ExecutionJournalError || selected instanceof ExecutionRefusedError)
          journalFailure = selected;
        throw selected;
      }
    }
    throw error;
  } finally {
    if (!deferred) observeExecutionCleanup(observe, journalFailure);
  }
}
