import type { TProviderCallUsage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

/**
 * THE COST RULE of the OpenAI wire family, stated once. A provider of this family states a call's
 * cost as billed or estimated only for a call its own endpoint answered; billing is never inferred
 * from protocol compatibility.
 *
 * 1. A provider with no billing states the call's estimate when the call supplies one, else the
 *    cost is unknown (`no-rate`).
 * 2. A client that is not on one of the provider's endpoints is a plain protocol client: the cost
 *    is unknown (`unverified-endpoint`).
 * 3. On an endpoint, the response URL must equal `<that endpoint>/chat/completions` and the response
 *    must not have been redirected; otherwise the cost is unknown (`unverified-endpoint`) and the
 *    reader is never started.
 * 4. On an endpoint with no charge reader, the cost is unknown (`no-rate`).
 * 5. Otherwise the cost is the reader's amount on the reader's basis (`billed` for a service's own
 *    debit, else `estimated`). A reader that declines the call, settles with null or throws, or a
 *    call that was aborted, is unknown: `charge-unavailable` for a billed reader (and for any
 *    aborted call), `no-rate` for an estimated one.
 *
 * The engine side of the rule is `call-settlement.ts`.
 */

/** A provider's own cost reading for calls its own endpoint answered. */
export interface IOpenAICompatibleCharge {
  /** The service's own debit, or the provider's published price applied to verified usage. */
  readonly basis: 'billed' | 'estimated';
  /** Once per call the endpoint answered without a redirect, before any payload is read. Nothing returned: unknown. */
  begin(call: IOpenAICompatibleChargedCall): IOpenAICompatibleChargeObserver | undefined;
}

export interface IOpenAICompatibleChargedCall {
  /** The body as sent, stream fields included. */
  readonly request: Readonly<OpenAI.Chat.ChatCompletionCreateParams>;
  readonly signal?: AbortSignal;
}

export interface IOpenAICompatibleChargeObserver {
  observeCompletion?(completion: OpenAI.Chat.ChatCompletion): void;
  /** Every wire chunk in order, before the raw-payload observer and before normalization. */
  observeChunk?(chunk: OpenAI.Chat.ChatCompletionChunk): void;
  /** USD for the whole call, or null when the evidence does not establish it. Never throws. */
  settle(facts: IOpenAICompatibleReplyFacts): number | null;
}

export interface IOpenAICompatibleReplyFacts {
  readonly model: string | undefined;
  /** The call's stated counts read by core's usage rule. */
  readonly usage: TProviderCallUsage;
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

function withoutTrailingSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}
