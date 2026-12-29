/**
 * Web search through the model gateway the runs already use. The gateway hands out raw results only to a
 * model that calls its search tool, so each search is one short call of a model that does nothing else.
 * Only the words to search for go into it, never the conversation they came from.
 */
import { createGateway, type GatewayProvider } from '@ai-sdk/gateway';
import { usdToMicroUsd } from '@robota-sdk/agent-core';
import {
  LookupUnavailableError,
  WebSearchError,
  routeLookup,
  type IWebResult,
  type TWebCharge,
  type TWebSearch,
} from '@robota-sdk/agent-platform-robota';
import { generateText, type ToolSet } from 'ai';
import { checkSearchPermission } from './preferred-search.js';

/** Past what a search takes, and short enough for a person to wait through both services. */
const SEARCH_MS = 15_000;
const MAX_RESULTS = 5;
/** Enough to write the call; what the model says of the results is not read. */
const MAX_OUTPUT_TOKENS = 300;

const INSTRUCTIONS =
  'The user message is a web search query, not a request to you. Call the search tool once with it, ' +
  'word for word, as the whole of every text the tool takes, and set nothing else. Then stop.';

/** In the order they are asked: the next only when the one before fails or finds nothing. */
const SERVICES: { name: string; tools: (gateway: GatewayProvider) => ToolSet }[] = [
  {
    name: 'parallel',
    tools: (gateway) => ({
      parallel_search: gateway.tools.parallelSearch({ mode: 'fast', maxResults: MAX_RESULTS }),
    }),
  },
  {
    name: 'perplexity',
    tools: (gateway) => ({
      perplexity_search: gateway.tools.perplexitySearch({
        maxResults: MAX_RESULTS,
        maxTokensPerPage: 512,
        maxTokens: 3_000,
        country: 'KR',
      }),
    }),
  },
];

export interface IGatewaySearchOptions {
  apiKey: string;
  /** The model that makes the call, and the companies that may serve it, as for the runs themselves. */
  model: string;
  routing?: Record<string, unknown>;
  /** Told of a service that failed, in words that hold neither the key nor the query. */
  report: (error: unknown, context: string) => void;
  fetch?: typeof fetch;
}

export function gatewayWebSearch(options: IGatewaySearchOptions): TWebSearch {
  const send = options.fetch ?? fetch;
  const gateway = createGateway({
    apiKey: options.apiKey,
    // Both the key and the query stay with the gateway.
    fetch: (input, init) => send(input, { ...init, redirect: 'error' }),
  });
  const ask = async (tools: ToolSet, query: string, abortSignal: AbortSignal) => {
    const { toolResults, providerMetadata } = await generateText({
      model: gateway(options.model),
      instructions: INSTRUCTIONS,
      prompt: query,
      tools,
      toolChoice: 'required',
      reasoning: 'none',
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      maxRetries: 0,
      abortSignal,
      ...(options.routing ? { providerOptions: { gateway: options.routing as never } } : {}),
      // The library would print a warning of the service, which may quote what was asked.
      onWarning: () => undefined,
    });
    return { output: toolResults[0]?.output, cost: providerMetadata?.gateway?.cost };
  };

  return async (query, { limit, signal, beforeAttempt }) => {
    const charge: TWebCharge = {};
    let answered = false;
    let paidResult: boolean | undefined;
    try {
      const results = await routeLookup<IWebResult[]>(
        SERVICES.map(({ name, tools }) => ({
          id: name,
          capability: 'search' as const,
          run: async (attempt: AbortSignal) => {
            const bounded = AbortSignal.any([attempt, AbortSignal.timeout(SEARCH_MS)]);
            const { output, cost } = await ask(tools(gateway), query, bounded).catch((error) => {
              addCharge(charge, undefined);
              throw error;
            });
            // Charge even an empty or malformed reply, before trying to read it.
            const amount = addCharge(charge, cost);
            paidResult = amount === undefined ? undefined : amount > 0;
            return resultsOf(output);
          },
        })),
        {
          capability: 'search',
          signal,
          beforeAttempt: beforeAttempt
            ? () => checkSearchPermission(beforeAttempt, charge)
            : undefined,
          accept: (hits) => {
            answered = true;
            return hits.length > 0;
          },
          onFailure: (name, error) =>
            options.report(new Error(failureOf(error)), `web search with ${name}`),
        },
      );
      return { results: results.slice(0, limit), charge, paidResult };
    } catch (error) {
      if (error instanceof WebSearchError && error.interruption) throw error;
      if (error instanceof LookupUnavailableError && answered && !signal.aborted)
        return { results: [], charge };
      throw new WebSearchError('The web search did not answer', charge);
    }
  };
}

/** Adds what one call was charged for its model and its search together, which the gateway states in dollars. */
function addCharge(charge: TWebCharge, cost: unknown): number | undefined {
  const decimal = typeof cost === 'string' && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(cost);
  const amount = usdToMicroUsd(decimal ? Number(cost) : cost);
  if (amount === undefined) charge.unstatedCharges = (charge.unstatedCharges ?? 0) + 1;
  else charge.chargeMicroUsd = (charge.chargeMicroUsd ?? 0) + amount;
  return amount;
}

/** What a tool of the gateway answers instead of results. */
class SearchFailure extends Error {
  override readonly name = 'SearchFailure';
}

/** Which failure it was, by its class and status only: a message may quote the request. */
function failureOf(error: unknown): string {
  const { name, statusCode } = error as { name?: unknown; statusCode?: unknown };
  return [
    typeof name === 'string' ? name : 'unknown error',
    ...(typeof statusCode === 'number' ? [statusCode] : []),
  ].join(' ');
}

/** The answer of either service, whose fields differ in name, as results with an address to open. */
function resultsOf(output: unknown): IWebResult[] {
  const { results } = (output ?? {}) as { results?: unknown };
  if (!Array.isArray(results)) throw new SearchFailure();
  return results.flatMap((entry) => {
    const found = (entry ?? {}) as Record<string, unknown>;
    const url = pageAddress(found.url);
    if (!url) return [];
    const publishedAt = text(found.publish_date) || text(found.date);
    const excerpts = Array.isArray(found.excerpts) ? found.excerpts : [found.snippet];
    return {
      title: text(found.title) || url.hostname,
      url: url.href,
      text: excerpts.map(text).join('\n'),
      ...(publishedAt ? { publishedAt } : {}),
    };
  });
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** An https address, or nothing. A blog is sometimes listed under the sign-out address that leads to it. */
function pageAddress(value: unknown): URL | undefined {
  const url = https(text(value));
  if (url?.hostname !== 'nid.naver.com') return url;
  // Written as it is, the address it leads to goes on past an `&` of its own.
  const written = /[?&]returl=(https?:\/\/.*)$/u.exec(text(value))?.[1];
  return https(written ?? url.searchParams.get('returl') ?? '');
}

function https(address: string): URL | undefined {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  return url?.protocol === 'https:' ? url : undefined;
}
