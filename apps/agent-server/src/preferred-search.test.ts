import { describe, expect, it, vi } from 'vitest';
import { preferredSearch } from './preferred-search.js';

const config = { searxngUrl: 'https://private.example.org/search', braveSearchKey: 'test-key' };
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
  it('tries the subscription service only for empty or failed results', async () => {
    const fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (url === config.searxngUrl) return Response.json({ results: [] });
      expect(new Headers(init?.headers).get('X-Subscription-Token')).toBe('test-key');
      return Response.json({ web: { results: [hit] } });
    });
    const result = await preferredSearch({ ...config, fetch })('news', args);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.charge).toEqual({ unstatedCharges: 1 });
    expect(result.results[0].url).toBe(hit.url);
  });
  it('keeps charges on fallback and never reports service errors containing credentials', async () => {
    const fetch = vi.fn(async () => {
      throw new Error(config.braveSearchKey);
    });
    const gateway = vi.fn(async () => ({ results: [], charge: { chargeMicroUsd: 24 } }));
    expect((await preferredSearch({ ...config, gateway, fetch })('news', args)).charge).toEqual({
      chargeMicroUsd: 24,
      unstatedCharges: 1,
    });
    await expect(preferredSearch({ ...config, fetch })('news', args)).rejects.toThrow(
      /^Search unavailable$/,
    );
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
