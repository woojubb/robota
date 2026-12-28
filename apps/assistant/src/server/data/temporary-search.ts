/** A direct display request. This port must never be used as the agent's persistent search. */
import { pageAddress, routeLookup } from '@robota-sdk/agent-platform-robota/lookup';

import { LIMITS, TEMPORARY_SEARCH_TERMS, type ITemporaryResult } from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse, type IRouteInput } from '../person/feature';
import type { IHost } from '../person/ports';

const MAX_BYTES = 512_000;
const COUNT = 5;

async function readResults(response: Response): Promise<ITemporaryResult[]> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('Search failed');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw new Error('Response too large');
    }
    text += decoder.decode(value, { stream: true });
  }
  const data = JSON.parse(text + decoder.decode()) as { web?: { results?: unknown } | null };
  if (data.web === null) return [];
  const results = data.web?.results;
  if (!Array.isArray(results)) throw new Error('Invalid search response');
  return results.slice(0, COUNT).flatMap((entry: Partial<ITemporaryResult> | null) => {
    const { title, url } = entry ?? {};
    const description = entry?.description ?? '';
    if (
      typeof url !== 'string' ||
      url.length > 2048 ||
      !url.startsWith('https://') ||
      !pageAddress(url) ||
      typeof title !== 'string' ||
      !title ||
      title.length > 512 ||
      typeof description !== 'string' ||
      description.length > 2048
    )
      return [];
    return [{ title, url, description }];
  });
}

export function createTemporarySearch(key: string, send = fetch) {
  return (query: string) =>
    routeLookup(
      [
        {
          id: 'brave',
          capability: 'search',
          async run(signal) {
            return readResults(
              await send('https://api.search.brave.com/res/v1/web/search', {
                method: 'POST',
                headers: {
                  'X-Subscription-Token': key,
                  'Content-Type': 'application/json',
                  Accept: 'application/json',
                },
                // Workers at this compatibility date only support manual or follow.
                // readResults rejects every redirect before a second origin can receive the key.
                redirect: 'manual',
                cache: 'no-store',
                signal,
                body: JSON.stringify({
                  q: query,
                  count: COUNT,
                  result_filter: ['web'],
                  text_decorations: false,
                  safesearch: 'strict',
                  country: 'KR',
                }),
              }),
            );
          },
        },
      ],
      { capability: 'search', signal: AbortSignal.timeout(8_000) },
    );
}

export function temporarySearch(core: ICore, host: IHost) {
  return async ({ body }: IRouteInput<'POST /temporary-search'>) => {
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (
      body.terms !== TEMPORARY_SEARCH_TERMS ||
      !query ||
      query.length > LIMITS.temporarySearchChars ||
      query.split(/\s+/u).length > 75 ||
      /\p{Cc}|@/u.test(query)
    )
      return refuse('invalid');
    if (!host.temporarySearch) return refuse('unavailable');
    if (!core.takeToday('temporarySearches', LIMITS.temporarySearchesPerDay))
      return refuse('person_daily_limit');
    if (!(await host.service.take('temporarySearches'))) return refuse('service_daily_limit');
    try {
      return { results: await host.temporarySearch(query) };
    } catch {
      return refuse('unavailable');
    }
  };
}
