import {
  WebSearchError,
  pageAddress,
  type IWebResult,
  type TWebCharge,
  type TWebSearch,
} from '@robota-sdk/agent-platform-robota';
import { bodyOf } from './response-body.js';

interface ISearchOptions {
  searxngUrl?: string;
  gateway?: TWebSearch;
  fetch?: typeof fetch;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

function resultsOf(output: unknown): IWebResult[] {
  if (!Array.isArray(output)) throw new Error('Invalid search results');
  return output.flatMap((entry: Record<string, unknown> | null) => {
    const url = text(entry?.url);
    if (!url.startsWith('https://') || !pageAddress(url)) return [];
    return [
      {
        title: text(entry?.title) || new URL(url).hostname,
        url,
        text: text(entry?.content) || text(entry?.description),
      },
    ];
  });
}

async function searxng(
  endpoint: string,
  send: typeof fetch,
  query: string,
  signal: AbortSignal,
): Promise<IWebResult[]> {
  const answer = await send(endpoint, {
    method: 'POST',
    body: new URLSearchParams({ q: query, format: 'json' }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    redirect: 'error',
  });
  if (!answer.ok) {
    await answer.body?.cancel();
    throw new Error('Search unavailable');
  }
  const { bytes, more } = await bodyOf(answer, 512_000);
  if (more) throw new Error('Search response too large');
  const data = JSON.parse(new TextDecoder().decode(bytes)) as { results?: unknown };
  return resultsOf(data.results);
}

export async function checkSearchPermission(
  beforeAttempt: () => Promise<void>,
  charge: TWebCharge = {},
): Promise<void> {
  try {
    await beforeAttempt();
  } catch (cause) {
    throw new WebSearchError('Search stopped', charge, { cause });
  }
}

/** Prefer a trusted SearXNG endpoint. Only the gateway can incur search charges. */
export function preferredSearch(options: ISearchOptions): TWebSearch {
  const { searxngUrl, gateway } = options;
  return async (query, request) => {
    const { limit, signal, beforeAttempt } = request;
    // Until dispatch to the gateway there is no paid attempt, even if the free endpoint was called.
    const stopIfCancelled = () => {
      if (signal.aborted) throw new WebSearchError('Search cancelled', {});
    };
    stopIfCancelled();
    if (searxngUrl) {
      if (beforeAttempt) await checkSearchPermission(beforeAttempt);
      stopIfCancelled();
      try {
        const results = await searxng(searxngUrl, options.fetch ?? fetch, query, signal);
        stopIfCancelled();
        if (results.length) return { results: results.slice(0, limit) };
        if (!gateway) return { results: [], charge: {} };
      } catch {
        // Never forward a transport error that may quote the query.
        stopIfCancelled();
      }
    }
    if (!gateway) throw new WebSearchError('Search unavailable', {});
    if (beforeAttempt) await checkSearchPermission(beforeAttempt);
    stopIfCancelled();
    try {
      return await gateway(query, request);
    } catch (error) {
      if (error instanceof WebSearchError && error.interruption) throw error;
      const charge = error instanceof WebSearchError ? error.charge : { unstatedCharges: 1 };
      throw new WebSearchError('Search unavailable', charge);
    }
  };
}
