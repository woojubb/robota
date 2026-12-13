import { verifiedProviderCallUsage } from '@robota-sdk/agent-core';

import { attestCost, chatCompletionsUrl, isOnEndpoint, statesCost } from './call-billing';

import type { IOpenAICompatibleBilling, IOpenAICompatibleChargeObserver } from './call-billing';
import type { TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

/** The engine side of the cost rule in `call-billing.ts` for one call. */
export interface ICallSettlement {
  /** Evidence from a whole response, read before the raw-payload observer sees it. */
  observeCompletion(completion: OpenAI.Chat.ChatCompletion): void;
  /** Evidence from one wire chunk, read before the raw-payload observer and normalization. */
  observeChunk(chunk: OpenAI.Chat.ChatCompletionChunk): void;
  /** The reply with the call's cost stated: the reader's amount, or unknown. */
  settle(reply: TUniversalMessage, aborted: boolean): Promise<TUniversalMessage>;
  /** A reply of a streamed call that a later frame replaced: its cost is unknown. */
  supersede(reply: TUniversalMessage): TUniversalMessage;
}

export interface IBeginCallSettlementInput {
  readonly billing: IOpenAICompatibleBilling | undefined;
  readonly client: OpenAI;
  readonly clientBaseUrl: string | undefined;
  readonly request: Readonly<OpenAI.Chat.ChatCompletionCreateParams>;
  readonly signal?: AbortSignal;
  readonly responseUrl?: string;
  readonly responseRedirected?: boolean;
}

/** Undefined when the rule states nothing for this call. Called once the endpoint has answered. */
export function beginCallSettlement(input: IBeginCallSettlementInput): ICallSettlement | undefined {
  const { billing, clientBaseUrl } = input;
  if (!statesCost(billing, clientBaseUrl)) return undefined;
  const basis = billing.charge?.basis ?? 'estimated';
  const supersede = <T extends TUniversalMessage>(reply: T): T => attestCost(reply, basis, null);
  const unknown: ICallSettlement = {
    observeCompletion: () => undefined,
    observeChunk: () => undefined,
    settle: async (reply) => attestCost(reply, basis, null),
    supersede,
  };

  const charge = billing.charge;
  if (!charge || !isOnEndpoint(clientBaseUrl, billing.endpoints)) return unknown;
  const endpoint = billing.endpoints.find((candidate) => isOnEndpoint(clientBaseUrl, [candidate]));
  if (
    endpoint === undefined ||
    input.responseUrl !== chatCompletionsUrl(endpoint) ||
    input.responseRedirected === true
  ) {
    return unknown;
  }
  const observer = charge.begin({
    client: input.client,
    request: input.request,
    ...(input.signal !== undefined && { signal: input.signal }),
  });
  if (!observer) return unknown;
  return observed(observer, basis, supersede);
}

function observed(
  observer: IOpenAICompatibleChargeObserver,
  basis: 'billed' | 'estimated',
  supersede: ICallSettlement['supersede'],
): ICallSettlement {
  // A reader that throws has not established the cost: the call settles unknown.
  let failed = false;
  const guard = (read: () => void): void => {
    try {
      read();
    } catch {
      failed = true;
    }
  };
  return {
    observeCompletion: (completion) => {
      guard(() => observer.observeCompletion?.(completion));
    },
    observeChunk: (chunk) => {
      guard(() => observer.observeChunk?.(chunk));
    },
    async settle(reply, aborted) {
      let cost: number | null = null;
      try {
        const model = reply.metadata?.['model'];
        cost = await observer.settle({
          model: typeof model === 'string' ? model : undefined,
          usage: verifiedProviderCallUsage(reply),
          aborted,
        });
      } catch {
        cost = null;
      }
      return attestCost(reply, basis, aborted || failed ? null : cost);
    },
    supersede,
  };
}

/**
 * The final usage frame of a streamed call, named the way an assembled reply is: the model that
 * answered and whether its token counts are complete.
 */
export function withStreamUsageEvidence(
  reply: TUniversalMessage,
  chunk: OpenAI.Chat.ChatCompletionChunk,
): TUniversalMessage {
  const usage = chunk.usage;
  return {
    ...reply,
    metadata: {
      ...reply.metadata,
      ...(chunk.model ? { model: chunk.model } : {}),
      usageProvenance:
        usage?.prompt_tokens !== undefined &&
        usage.completion_tokens !== undefined &&
        usage.total_tokens !== undefined
          ? 'complete'
          : 'partial',
    },
  };
}
