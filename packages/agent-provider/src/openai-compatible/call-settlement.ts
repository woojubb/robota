import { readCallUsage, usdToMicroUsd } from '@robota-sdk/agent-core';

import { chatCompletionsUrl, isOnEndpoint } from './call-billing';
import { parseChatCompletionUsage } from './chat-completion-usage';

import type { IOpenAICompatibleBilling, IOpenAICompatibleChargeObserver } from './call-billing';
import type {
  IProviderCallStatement,
  ITokenUsageWithPromptCache,
  TProviderCallCost,
} from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

type TStatedUsage = NonNullable<IProviderCallStatement['usage']>;

/** What a call states to the cost rule's estimate hook: the model and the counts as the wire gave them. */
export type TOpenAICompatibleEstimate = (input: {
  readonly model: string | undefined;
  readonly usage: IProviderCallStatement['usage'];
}) => TProviderCallCost;

/** The engine side of the cost rule in `call-billing.ts` for one call. */
export interface ICallSettlement {
  /** Evidence from a whole response, read before the raw-payload observer sees it. */
  observeCompletion(completion: OpenAI.Chat.ChatCompletion): void;
  /** Evidence from one wire chunk, read before the raw-payload observer and normalization. */
  observeChunk(chunk: OpenAI.Chat.ChatCompletionChunk): void;
  /** The chunk the parser reads (after the provider's normalization): its model and usage. */
  observeNormalized(chunk: OpenAI.Chat.ChatCompletionChunk): void;
  /** The one statement of the call. */
  statement(aborted: boolean): IProviderCallStatement;
}

export interface IBeginCallSettlementInput {
  readonly billing: IOpenAICompatibleBilling | undefined;
  readonly estimate?: TOpenAICompatibleEstimate;
  readonly clientBaseUrl: string | undefined;
  readonly request: Readonly<OpenAI.Chat.ChatCompletionCreateParams>;
  readonly signal?: AbortSignal;
  readonly responseUrl?: string;
  readonly responseRedirected?: boolean;
  readonly requestId?: string;
}

type TCostSource =
  | { readonly kind: 'fixed'; readonly cost: TProviderCallCost }
  | { readonly kind: 'estimate' }
  | {
      readonly kind: 'reader';
      readonly basis: 'billed' | 'estimated';
      readonly observer: IOpenAICompatibleChargeObserver | undefined;
    };

/** Called once the endpoint has answered. */
export function beginCallSettlement(input: IBeginCallSettlementInput): ICallSettlement {
  const source = costSource(input);
  let failed = false;
  // A reader that throws has not established the cost: the call settles unknown.
  const guard = (read: () => void): void => {
    try {
      read();
    } catch {
      failed = true;
    }
  };
  let usage: Partial<ITokenUsageWithPromptCache> | undefined;
  let model: string | undefined;
  const observer = source.kind === 'reader' ? source.observer : undefined;

  return {
    observeCompletion(completion) {
      guard(() => observer?.observeCompletion?.(completion));
      if (typeof completion.model === 'string' && completion.model.length > 0) {
        model = completion.model;
      }
      if (completion.usage) usage = parseChatCompletionUsage(completion.usage);
    },
    observeChunk(chunk) {
      guard(() => observer?.observeChunk?.(chunk));
    },
    observeNormalized(chunk) {
      if (chunk.model) model = chunk.model;
      if (chunk.usage) usage = parseChatCompletionUsage(chunk.usage);
    },
    statement(aborted) {
      const stated: TStatedUsage | undefined =
        usage === undefined
          ? undefined
          : { ...usage, ...(aborted && { incomplete: true as const }) };
      return {
        ...(stated && { usage: stated }),
        cost: cost(source, input, { model, usage: stated, aborted, failed }),
        ...(input.requestId !== undefined && { requestId: input.requestId }),
      };
    },
  };
}

function costSource(input: IBeginCallSettlementInput): TCostSource {
  const { billing, clientBaseUrl } = input;
  if (billing === undefined) return { kind: 'estimate' };
  const unverified: TCostSource = {
    kind: 'fixed',
    cost: { status: 'unknown', reason: 'unverified-endpoint' },
  };
  const endpoint = billing.endpoints.find((candidate) => isOnEndpoint(clientBaseUrl, [candidate]));
  if (endpoint === undefined) return unverified;
  if (input.responseUrl !== chatCompletionsUrl(endpoint) || input.responseRedirected === true) {
    return unverified;
  }
  const charge = billing.charge;
  if (!charge) return { kind: 'fixed', cost: { status: 'unknown', reason: 'no-rate' } };
  return {
    kind: 'reader',
    basis: charge.basis,
    observer: charge.begin({
      request: input.request,
      ...(input.signal !== undefined && { signal: input.signal }),
    }),
  };
}

function cost(
  source: TCostSource,
  input: IBeginCallSettlementInput,
  facts: {
    readonly model: string | undefined;
    readonly usage: TStatedUsage | undefined;
    readonly aborted: boolean;
    readonly failed: boolean;
  },
): TProviderCallCost {
  if (source.kind === 'fixed') return source.cost;
  if (source.kind === 'estimate') {
    return (
      input.estimate?.({ model: facts.model, usage: facts.usage }) ?? {
        status: 'unknown',
        reason: 'no-rate',
      }
    );
  }
  const unavailable: TProviderCallCost = {
    status: 'unknown',
    reason: source.basis === 'billed' || facts.aborted ? 'charge-unavailable' : 'no-rate',
  };
  if (!source.observer || facts.aborted || facts.failed) return unavailable;
  let usd: number | null;
  try {
    usd = source.observer.settle({
      model: facts.model,
      usage: readCallUsage(facts.usage),
      aborted: facts.aborted,
    });
  } catch {
    return unavailable;
  }
  const amountMicroUsd = usdToMicroUsd(usd);
  return amountMicroUsd === undefined ? unavailable : { status: source.basis, amountMicroUsd };
}
