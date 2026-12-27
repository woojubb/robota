import {
  WebSearchError,
  pageAddress,
  type IWebResult,
  type TWebSearch,
} from '@robota-sdk/agent-platform-robota';
import { bodyOf } from './response-body.js';

interface ISearchOptions {
  searxngUrl?: string;
  braveSearchKey?: string;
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

/** Host-controlled destinations only. Never forward a subscription header through a redirect. */
export function preferredSearch(options: ISearchOptions): TWebSearch {
  const { searxngUrl, braveSearchKey, gateway } = options;
  return async (query, { limit, signal }) => {
    let unstatedCharges = 0;
    let answered = false;
    for (const service of ['searxng', 'brave'] as const) {
      signal.throwIfAborted();
      const local = service === 'searxng';
      if (local ? !searxngUrl : !braveSearchKey) continue;
      const parameters = new URLSearchParams({ q: query });
      if (local) parameters.set('format', 'json');
      else parameters.set('count', String(limit));
      const endpoint = local
        ? String(searxngUrl)
        : 'https://api.search.brave.com/res/v1/web/search?' + parameters;
      try {
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(4500)]);
        if (!local) unstatedCharges++;
        const answer = await (options.fetch ?? fetch)(endpoint, {
          redirect: 'error',
          signal: bounded,
          ...(local
            ? { method: 'POST', body: parameters }
            : {
                headers: {
                  'X-Subscription-Token': String(braveSearchKey),
                  Accept: 'application/json',
                },
              }),
        });
        if (!answer.ok) {
          await answer.body?.cancel();
          continue;
        }
        const { bytes, more } = await bodyOf(answer, 512_000);
        if (more) continue;
        const data = JSON.parse(new TextDecoder().decode(bytes)) as {
          results?: unknown;
          web?: { results?: unknown };
        };
        const results = resultsOf(local ? data.results : data.web?.results);
        answered = true;
        if (results.length)
          return {
            results: results.slice(0, limit),
            ...(unstatedCharges ? { charge: { unstatedCharges } } : {}),
          };
      } catch {
        // The exception may hold the URL, query or credentials. Continue only on an active run.
        signal.throwIfAborted();
      }
    }
    signal.throwIfAborted();
    const charge = unstatedCharges ? { unstatedCharges } : {};
    if (!gateway) {
      if (answered) return { results: [], charge };
      throw new WebSearchError('Search unavailable', charge);
    }
    try {
      const result = await gateway(query, { limit, signal });
      if (!unstatedCharges) return result;
      return {
        ...result,
        charge: {
          ...result.charge,
          unstatedCharges: unstatedCharges + (result.charge?.unstatedCharges ?? 0),
        },
      };
    } catch (error) {
      const paid = error instanceof WebSearchError ? error.charge : { unstatedCharges: 1 };
      throw new WebSearchError('Search unavailable', {
        ...paid,
        ...(unstatedCharges
          ? { unstatedCharges: unstatedCharges + (paid.unstatedCharges ?? 0) }
          : {}),
      });
    }
  };
}
