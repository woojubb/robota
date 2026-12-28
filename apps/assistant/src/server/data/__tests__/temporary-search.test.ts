import { describe, expect, it, vi } from 'vitest';
import { TEMPORARY_SEARCH_TERMS } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';
import { createTemporarySearch } from '../temporary-search';

const query = 'example query';
const body = { query, terms: TEMPORARY_SEARCH_TERMS };
const route = 'POST /temporary-search';
const result = {
  title: 'example hit',
  description: 'example excerpt',
  url: 'https://example.org/',
};
const results = [result];

describe('temporary search', () => {
  it('requires configuration and a current acceptance before taking any quota', async () => {
    const disabled = stage();
    expect((await disabled.request('GET /start')).body).not.toHaveProperty('temporarySearch');
    expect((await disabled.request(route, { body })).status).toBe(503);
    const temporarySearch = vi.fn(async () => results);
    const t = stage({ host: { temporarySearch } });
    expect((await t.request('GET /start')).body).toHaveProperty('temporarySearch', true);
    for (const invalid of [
      { query },
      { ...body, terms: 'old' },
      ...['', ' \n ', 'a'.repeat(201), 'a '.repeat(76), 'me@example.org', 'a\nb', null].map(
        (value) => ({ ...body, query: value }),
      ),
    ]) {
      expect((await t.request(route, { body: invalid })).status).toBe(400);
    }
    expect(temporarySearch).not.toHaveBeenCalled();
    expect(await t.request(route, { body })).toEqual({ status: 200, body: { results } });
    expect(temporarySearch).toHaveBeenCalledWith(query);
    t.restart();
    const records = JSON.stringify([
      await t.request('GET /export'),
      await t.request('GET /start'),
      t.world.logs,
    ]);
    for (const value of [query, result.description, result.title, result.url])
      expect(records).not.toContain(value);
    expect(t.world.reserved).toEqual([]);
    expect(t.world.settled).toEqual([]);
  });

  it('bounds concurrent and failed calls even across restarts and redacts provider errors', async () => {
    const temporarySearch = vi.fn(async () => {
      throw new Error('secret detail');
    });
    const t = stage({ host: { temporarySearch } });
    const answers = await Promise.all(Array.from({ length: 4 }, () => t.request(route, { body })));
    expect(answers.map((a) => a.status).sort()).toEqual([429, 503, 503, 503]);
    expect(JSON.stringify([answers, t.world.logs])).not.toContain('secret detail');
    t.restart();
    expect((await t.request(route, { body })).status).toBe(429);
    expect(temporarySearch).toHaveBeenCalledTimes(3);
    t.world.now += 86_400_000;
    t.host.service.take = async (what) => what !== 'temporarySearches';
    expect((await t.request(route, { body })).body).toMatchObject({
      error: { code: 'service_daily_limit' },
    });
    expect(temporarySearch).toHaveBeenCalledTimes(3);
  });

  it('only sends the explicit query to the fixed provider and returns display fields', async () => {
    const search = createTemporarySearch('fake-token', async (path, init) => {
      expect(path).toBe('https://api.search.brave.com/res/v1/web/search');
      expect(init).toMatchObject({ redirect: 'manual', cache: 'no-store', method: 'POST' });
      expect(new Headers(init?.headers).get('X-Subscription-Token')).toBe('fake-token');
      expect(JSON.parse(String(init?.body))).toMatchObject({
        q: query,
        count: 5,
        text_decorations: false,
      });
      return Response.json({
        web: {
          results: [
            { ...result, extra: 'discard' },
            null,
            ...['https://localhost/', 'javascript:alert(1)', 'https://user:pw@example.org/'].map(
              (url) => ({ ...result, url }),
            ),
          ],
        },
      });
    });
    expect(await search(query)).toEqual(results);
  });

  it('allows empty web results and descriptions without mistaking them for outages', async () => {
    const empty = createTemporarySearch('fixture', async () =>
      Response.json({ type: 'search', web: null }),
    );
    expect(await empty(query)).toEqual([]);
    const hit = createTemporarySearch('fixture', async () =>
      Response.json({ web: { results: [{ ...result, description: null }] } }),
    );
    expect(await hit(query)).toEqual([{ ...result, description: '' }]);
  });

  it('refuses a redirect in Workers without forwarding credentials to its target', async () => {
    const send = vi.fn<typeof fetch>(async () =>
      Response.redirect('https://elsewhere.example/', 302),
    );
    await expect(createTemporarySearch('fixture', send)(query)).rejects.toThrow(
      'Lookup unavailable',
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[1]?.redirect).toBe('manual');
  });

  it('rejects invalid, oversized or failed responses without exposing them', async () => {
    for (const response of [
      Response.json({ unrelated: 'private' }),
      new Response('x'.repeat(520_000)),
      new Response('private', { status: 429 }),
    ]) {
      const search = createTemporarySearch('fake-token', async () => response);
      await expect(search(query)).rejects.toThrow('Lookup unavailable');
    }
  });
});
