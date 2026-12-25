import { describe, expect, it, vi } from 'vitest';

import {
  ImportFailed,
  IMPORT_TIMEOUT_MS,
  admitUrl,
  importPage,
  MAX_BYTES,
  MAX_REDIRECTS,
} from '../importer';

const BODY = `<html><head><title>Shop</title></head><body><p>${'We bake bread every morning. '.repeat(10)}</p></body></html>`;
const html = (body = BODY, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

describe('admitUrl', () => {
  it.each([
    'https://example.com/page',
    'http://example.com',
    'https://sub.example.co.uk/a?b=c#d',
    'https://example.com:443/x',
  ])('allows %s', (raw) => expect(admitUrl(raw)).toBeDefined());

  it.each([
    'ftp://example.com',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pass@example.com',
    'https://example.com:8080',
    'http://127.0.0.1/',
    'http://10.0.0.1/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://[::1]/',
    'http://localhost/',
    'http://LOCALHOST./',
    'http://intranet/',
    'http://printer.local/',
    'http://db.internal/',
    'http://app.localhost/',
    'not a url',
    '',
  ])('refuses %s', (raw) => expect(admitUrl(raw)).toBeUndefined());
});

describe('importPage', () => {
  it('reads a page', async () => {
    const got = await importPage('https://example.com/a', async () => html(), 'agent');
    expect(got.title).toBe('Shop');
    expect(got.text).toContain('We bake bread');
    expect(got.sourceUrl).toBe('https://example.com/a');
  });

  it('follows redirects by hand and rechecks each target', async () => {
    const seen: string[] = [];
    const fetcher = async (url: string, init?: RequestInit) => {
      seen.push(url);
      expect(init?.redirect).toBe('manual');
      return url.endsWith('/a') ? redirect('/b') : html();
    };
    const got = await importPage('https://example.com/a', fetcher, 'agent');
    expect(seen).toEqual(['https://example.com/a', 'https://example.com/b']);
    expect(got.sourceUrl).toBe('https://example.com/b');
  });

  it.each([
    'http://127.0.0.1/admin',
    'http://localhost/',
    'https://x.internal/',
    'file:///etc/passwd',
    'https://example.com:8443/',
  ])('refuses a redirect to %s', async (target) => {
    const seen: string[] = [];
    await expect(
      importPage(
        'https://example.com/a',
        async (url) => (seen.push(url), redirect(target)),
        'agent',
      ),
    ).rejects.toBeInstanceOf(ImportFailed);
    expect(seen).toEqual(['https://example.com/a']);
  });

  it('stops after three redirects', async () => {
    let calls = 0;
    await expect(
      importPage(
        'https://example.com/0',
        async () => ((calls += 1), redirect(`/${calls}`)),
        'agent',
      ),
    ).rejects.toBeInstanceOf(ImportFailed);
    expect(calls).toBe(MAX_REDIRECTS + 1);
  });

  it('refuses other types, errors and thin pages', async () => {
    const one = (response: Response) =>
      importPage('https://example.com/', async () => response, 'agent');
    await expect(
      one(new Response('{}', { headers: { 'content-type': 'application/json' } })),
    ).rejects.toBeInstanceOf(ImportFailed);
    await expect(one(html(BODY, 404))).rejects.toBeInstanceOf(ImportFailed);
    await expect(one(html('<p>Too short</p>'))).rejects.toBeInstanceOf(ImportFailed);
    await expect(
      importPage(
        'https://example.com/',
        async () => {
          throw new TypeError('down');
        },
        'agent',
      ),
    ).rejects.toBeInstanceOf(ImportFailed);
  });

  it('accepts plain text and Markdown', async () => {
    const text = 'A line of plain words that is long enough to be kept. '.repeat(3);
    const plain = await importPage(
      'https://example.com/a.txt',
      async () => new Response(text, { headers: { 'content-type': 'text/plain' } }),
      'agent',
    );
    expect(plain.text.length).toBeGreaterThan(80);
    const md = await importPage(
      'https://example.com/a.md',
      async () =>
        new Response(`# Notes\n${text}`, { headers: { 'content-type': 'text/markdown' } }),
      'agent',
    );
    expect(md.title).toBe('Notes');
  });

  it('reads at most one megabyte', async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 100_000;
        controller.enqueue(new TextEncoder().encode('word '.repeat(20_000)));
        if (pulled > 50_000_000) controller.close();
      },
    });
    const got = await importPage(
      'https://example.com/big',
      async () => new Response(stream, { headers: { 'content-type': 'text/plain' } }),
      'agent',
    );
    expect(got.text.length).toBeLessThanOrEqual(MAX_BYTES);
    expect(pulled).toBeLessThan(5_000_000);
  });

  it('gives up when the page never answers', async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | null | undefined;
      const never = (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init?.signal;
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      const failed = expect(
        importPage('https://example.com/', never, 'agent'),
      ).rejects.toBeInstanceOf(ImportFailed);
      vi.advanceTimersByTime(IMPORT_TIMEOUT_MS - 1);
      expect(signal?.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(signal?.aborted).toBe(true);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });

  it('cuts the text at the entry limit', async () => {
    const long = 'Plenty of words here. '.repeat(5_000);
    const got = await importPage(
      'https://example.com/',
      async () => new Response(long, { headers: { 'content-type': 'text/plain' } }),
      'agent',
    );
    expect([...got.text].length).toBe(60_000);
  });
});
