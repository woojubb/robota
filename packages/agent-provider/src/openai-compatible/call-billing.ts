import { attestProviderBilledCost, attestProviderEstimatedCost } from '@robota-sdk/agent-core';

import type { IVerifiedProviderCallUsage, TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

/**
 * THE COST RULE of the OpenAI wire family, stated once. A provider of this family states a call's
 * cost only for a call its own endpoint answered; billing is never inferred from protocol
 * compatibility.
 *
 * 1. A provider with no billing states nothing.
 * 2. A client that is not on one of the provider's endpoints is a plain protocol client: the cost
 *    is unknown.
 * 3. On an endpoint with no charge reader, nothing is stated.
 * 4. On an endpoint with a charge reader, the response URL must equal `<that endpoint>/chat/completions`
 *    and the response must not have been redirected; otherwise the cost is unknown and the reader is
 *    never started. Otherwise the cost is the reader's amount. A reader that declines the call,
 *    settles with null, or a call that was aborted is unknown.
 *
 * "Unknown" is an explicit null written on the reply's cost attestation, on the reader's basis
 * (`billed` for a service's own debit, else `estimated`), never an absent statement. The engine side
 * of the rule is `call-settlement.ts`; a surface outside the shared call applies rule 2 alone with
 * `stateCostOffEndpoint`.
 */

/** A provider's own cost reading for calls its own endpoint answered. */
export interface IOpenAICompatibleCharge {
  /** The service's own debit, or the provider's published price applied to verified usage. */
  readonly basis: 'billed' | 'estimated';
  /** Once per call the endpoint answered without a redirect, before any payload is read. Nothing returned: unknown. */
  begin(call: IOpenAICompatibleChargedCall): IOpenAICompatibleChargeObserver | undefined;
}

export interface IOpenAICompatibleChargedCall {
  /** The client that sent the call, for a charge that must ask the same service for a receipt. */
  readonly client: OpenAI;
  /** The body as sent, stream fields included. */
  readonly request: Readonly<OpenAI.Chat.ChatCompletionCreateParams>;
  readonly signal?: AbortSignal;
}

export interface IOpenAICompatibleChargeObserver {
  observeCompletion?(completion: OpenAI.Chat.ChatCompletion): void;
  /** Every wire chunk in order, before the raw-payload observer and before normalization. */
  observeChunk?(chunk: OpenAI.Chat.ChatCompletionChunk): void;
  /** USD for the whole call, or null when the evidence does not establish it. Never throws. */
  settle(reply: IOpenAICompatibleReplyFacts): number | null | Promise<number | null>;
}

export interface IOpenAICompatibleReplyFacts {
  readonly model: string | undefined;
  readonly usage: IVerifiedProviderCallUsage;
  readonly aborted: boolean;
}

/** What a provider states about where its calls are billed (package-internal). */
export interface IOpenAICompatibleBilling {
  readonly endpoints: readonly string[];
  readonly charge?: IOpenAICompatibleCharge;
}

/** The family's one endpoint rule: the URL is one of `endpoints`, ignoring one trailing slash. Undefined is not. */
export function isOnEndpoint(
  clientBaseUrl: string | undefined,
  endpoints: readonly string[],
): boolean {
  if (clientBaseUrl === undefined) return false;
  const url = withoutTrailingSlash(clientBaseUrl);
  return endpoints.some((endpoint) => withoutTrailingSlash(endpoint) === url);
}

/** The endpoint's Chat Completions URL, ignoring one trailing slash on the endpoint. */
export function chatCompletionsUrl(endpoint: string): string {
  return `${withoutTrailingSlash(endpoint)}/chat/completions`;
}

/** The base URL a client sends to; undefined when it cannot be read (a test double). */
export function readClientBaseUrl(client: object | undefined): string | undefined {
  const baseURL: unknown = (client as { baseURL?: unknown } | undefined)?.baseURL;
  return typeof baseURL === 'string' && baseURL.length > 0 ? baseURL : undefined;
}

/** Whether the rule states a cost for a call from this client at all (rules 1 and 3 state nothing). */
export function statesCost(
  billing: IOpenAICompatibleBilling | undefined,
  clientBaseUrl: string | undefined,
): billing is IOpenAICompatibleBilling {
  if (billing === undefined) return false;
  return !isOnEndpoint(clientBaseUrl, billing.endpoints) || billing.charge !== undefined;
}

/** Write the cost on the reader's basis; a number outside what a cost can be is unknown. */
export function attestCost<T extends TUniversalMessage>(
  reply: T,
  basis: 'billed' | 'estimated',
  cost: number | null,
): T {
  const stated = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null;
  return basis === 'billed'
    ? attestProviderBilledCost(reply, stated)
    : attestProviderEstimatedCost(reply, stated);
}

/** For a surface outside the shared call (a Responses API): rule (2) only. */
export function stateCostOffEndpoint<T extends TUniversalMessage>(
  reply: T,
  billing: IOpenAICompatibleBilling | undefined,
  clientBaseUrl: string | undefined,
): T {
  if (billing === undefined || isOnEndpoint(clientBaseUrl, billing.endpoints)) return reply;
  return attestCost(reply, billing.charge?.basis ?? 'estimated', null);
}

function withoutTrailingSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}
