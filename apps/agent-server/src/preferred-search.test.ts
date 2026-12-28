import { WebSearchError } from '@robota-sdk/agent-platform-robota';
import { describe, expect, it, vi } from 'vitest';
import { preferredSearch } from './preferred-search.js';

const config = { searxngUrl: 'https://private.example.org/search' };
const args = { limit: 1, signal: new AbortController().signal };
const hit = { url: 'https://example.org/news', title: 'News', content: 'Result' };
describe('project search routes', () => {
  it('posts to the configured service without credentials or extra billable calls', async () => {
    const gateway = vi.fn();
    const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) =>
      Response.json({ results: [{ url: 'file:///a' }, hit, hit] }),
    );
    const result = await preferredSearch({ ...config, gateway, fetch })('news & sports', args);
    expect(result).toEqual({ results: [{ url: hit.url, title: hit.title, text: 'Result' }] });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(config.searxngUrl);
    expect(init?.headers).toBeUndefined();
    expect(init?.redirect).toBe('error');
    expect(String(init?.body)).toBe('q=news+%26+sports&format=json');
    expect(gateway).not.toHaveBeenCalled();
  });
  it.each([
    ['empty', () => Response.json({ results: [] })],
    ['invalid', () => Response.json({})],
    ['oversize', () => Response.json({ results: [hit], value: 'x'.repeat(512_000) })],
    ['unavailable', () => new Response('error', { status: 503 })],
  ])('uses the gateway once after an %s SearXNG response', async (_, response) => {
    const fetch = vi.fn(async () => response());
    const answer = { results: [], charge: { chargeMicroUsd: 24, unstatedCharges: 1 } };
    const gateway = vi.fn(async () => answer);
    expect(await preferredSearch({ ...config, gateway, fetch })('news', args)).toEqual(answer);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(gateway).toHaveBeenCalledExactlyOnceWith('news', args);
  });
  it('keeps valid empty results without a gateway, and makes no extra calls', async () => {
    const fetch = vi.fn(async () => Response.json({ results: [] }));
    expect(await preferredSearch({ ...config, fetch })('news', args)).toEqual({
      results: [],
      charge: {},
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('keeps charges on failure and never reports a query from either service', async () => {
    const fetch = vi.fn(async () => {
      throw new Error('private query');
    });
    const charge = { chargeMicroUsd: 24, unstatedCharges: 1 };
    const gateway = vi.fn(async () => {
      throw new WebSearchError('private query', charge);
    });
    await expect(
      preferredSearch({ ...config, gateway, fetch })('news', args),
    ).rejects.toMatchObject({
      message: 'Search unavailable',
      charge,
    });
    await expect(preferredSearch({ ...config, fetch })('news', args)).rejects.toMatchObject({
      message: 'Search unavailable',
      charge: {},
    });
  });
  it('does not fall through after cancellation', async () => {
    const controller = new AbortController();
    const fetch = vi.fn(async () => {
      controller.abort();
      throw new Error();
    });
    const gateway = vi.fn();
    await expect(
      preferredSearch({ ...config, fetch, gateway })('news', {
        ...args,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(gateway).not.toHaveBeenCalled();
  });
});
