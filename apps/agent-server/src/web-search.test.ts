import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';

import { describe, expect, it, vi } from 'vitest';

import { gatewayWebSearch } from './web-search.js';

const { query, first, second } = JSON.parse(
  readFileSync(new URL('./__fixtures__/searches.json', import.meta.url), 'utf8'),
);
const KEY = 'fixture-key-0123456789';
const ROUTING = { only: ['anthropic'], zeroDataRetention: true };
const none = (answer: typeof first) => {
  const copy = structuredClone(answer);
  copy.content[1].result.results = [];
  return copy;
};

type TAnswer = object | ((init: RequestInit) => Response | Promise<Response>);

/** A search over a gateway that answers its calls in turn, with what it was asked and what was logged. */
function search(...answers: TAnswer[]) {
  const asked: { url: string; init: RequestInit; body: any; headers: Headers }[] = [];
  const logged: string[] = [];
  const fetched = vi.fn(async (url: unknown, init: RequestInit = {}) => {
    const { headers, body } = init;
    asked.push({
      url: String(url),
      init,
      body: JSON.parse(String(body)),
      headers: new Headers(headers),
    });
    const answer = answers[asked.length - 1] ?? new Error('Nobody expected this call');
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer(init) : Response.json(answer);
  });
  const run = gatewayWebSearch({
    apiKey: KEY,
    model: 'anthropic/claude-haiku-5.5',
    routing: ROUTING,
    fetch: fetched as unknown as typeof fetch,
    report: (error, context) => logged.push(`${context}: ${(error as Error).message}`),
  });
  return {
    asked,
    logged,
    ask: (signal = new AbortController().signal, limit = 6) => run(query, { limit, signal }),
  };
}

describe('a search through the gateway', () => {
  it('gives the address, title, text and date of what the first service found', async () => {
    const { ask, asked, logged } = search(first);
    const { results } = await ask();
    const [article, guide] = first.content[1].result.results;
    expect(results).toEqual([
      {
        title: article.title,
        url: article.url,
        text: article.excerpts.join('\n'),
        publishedAt: '2026-11-19',
      },
      // A page without a title is named by its site; an address that is not https is left out.
      { title: 'i121.example', url: guide.url, text: guide.excerpts[0] },
    ]);
    expect(asked).toHaveLength(1);
    expect(logged).toEqual([]);
  });

  it('asks the one model company for one forced, short call without thinking', async () => {
    const { ask, asked } = search(first);
    await ask();
    const [{ url, init, body, headers } = {} as never] = asked;
    expect(url).toBe('https://ai-gateway.vercel.sh/v4/ai/language-model');
    expect(headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(headers.get('ai-language-model-id')).toBe('anthropic/claude-haiku-5.5');
    // The key and the query go to this address alone.
    expect(init.redirect).toBe('error');
    expect(body).toMatchObject({
      maxOutputTokens: 300,
      reasoning: 'none',
      toolChoice: { type: 'required' },
      providerOptions: { gateway: ROUTING },
      tools: [{ id: 'gateway.parallel_search', args: { mode: 'fast', maxResults: 5 } }],
    });
    // Nothing of the conversation: the words to search for are all the call says of it.
    expect(body.prompt.at(-1)).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: query }],
    });
    expect(body.prompt[0].content).toContain('word for word');
  });

  it.each([
    ['refuses', () => Response.json({ error: { message: query } }, { status: 503 })],
    ['finds nothing', none(first)],
    [
      'says it failed',
      {
        ...first,
        content: [
          first.content[0],
          { ...first.content[1], result: { error: 'rate_limit', message: query } },
        ],
      },
    ],
    ['is never asked by the model', { ...first, content: [{ type: 'text', text: 'No.' }] }],
  ])('asks the second service when the first %s', async (_what, answer) => {
    const { ask, asked, logged } = search(answer as TAnswer, second);
    const { results } = await ask();
    expect(asked[1]?.body.tools).toMatchObject([
      {
        id: 'gateway.perplexity_search',
        args: { maxResults: 5, maxTokensPerPage: 512, maxTokens: 3000, country: 'KR' },
      },
    ]);
    const [blog, , , , news] = second.content[1].result.results;
    expect(results).toEqual([
      // What a sign-out address leads to, when that is an https address, is the page itself.
      {
        title: blog.title,
        url: 'https://blog.naver.com/PostView.naver?blogId=someone&logNo=224',
        text: blog.snippet,
        publishedAt: '2026-12-01',
      },
      expect.objectContaining({ url: 'https://blog.naver.com/someone/225' }),
      { title: news.title, url: news.url, text: news.snippet, publishedAt: '2026-12-17' },
    ]);
    expect(logged.join()).not.toContain(query);
  });

  it.each([302, 307])(
    'refuses a %i in native fetch and sends only the fallback to the gateway',
    async (status) => {
      const calls: { path?: string; key?: string; body: string }[] = [];
      const server = createServer(async (request, response) => {
        calls.push({
          path: request.url,
          key: request.headers.authorization,
          body: await text(request),
        });
        // A same-origin redirect would keep the authorization header and a 307 also the query.
        if (calls.length === 1) response.writeHead(status, { location: '/leak' }).end();
        else
          response
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify(second));
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected a loopback address');
        const run = gatewayWebSearch({
          apiKey: KEY,
          model: 'anthropic/claude-haiku-5.5',
          routing: ROUTING,
          fetch: (url, init) => {
            if (String(url) !== 'https://ai-gateway.vercel.sh/v4/ai/language-model')
              throw new Error('Unexpected endpoint');
            return fetch(`http://127.0.0.1:${address.port}/gateway`, init);
          },
          report: vi.fn(),
        });
        const answer = await run(query, { signal: new AbortController().signal, limit: 1 });
        expect(calls.map((call) => call.path)).toEqual(['/gateway', '/gateway']);
        for (const call of calls) expect(call.key).toBe(`Bearer ${KEY}`);
        expect(calls.map((call) => JSON.parse(call.body).tools[0].id)).toEqual([
          'gateway.parallel_search',
          'gateway.perplexity_search',
        ]);
        expect(answer.results[0]?.title).toBe(second.content[1].result.results[0].title);
        expect(answer.charge).toEqual({ chargeMicroUsd: 5_791, unstatedCharges: 1 });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );

  it('says what it was charged, over both services, and for which of them nobody said', async () => {
    const unpriced = structuredClone(none(first));
    delete unpriced.providerMetadata.gateway.cost;
    const charges = async (...answers: TAnswer[]) => (await search(...answers).ask()).charge;
    // A part of a millionth of a dollar counts as a whole one, as for a model call.
    expect(await charges(first)).toEqual({ chargeMicroUsd: 2_274 });
    expect(await charges(none(first), second)).toEqual({ chargeMicroUsd: 2_274 + 5_791 });
    expect(await charges(none(first), none(second))).toEqual({ chargeMicroUsd: 2_274 + 5_791 });
    expect(await charges(none(first), new Error('down'))).toEqual({
      chargeMicroUsd: 2_274,
      unstatedCharges: 1,
    });
    for (const unstated of [new Error('down'), unpriced])
      expect(await charges(unstated, second)).toEqual({
        chargeMicroUsd: 5_791,
        unstatedCharges: 1,
      });
  });

  it('keeps what one service stated when neither gives anything to use', async () => {
    const useless = structuredClone(first);
    useless.content[1].result = { error: 'timeout', message: query };
    await expect(search(useless, new Error('down')).ask()).rejects.toMatchObject({
      charge: { chargeMicroUsd: 2_274, unstatedCharges: 1 },
    });
  });

  it('gives no more results than were asked for', async () => {
    const { ask } = search(first);
    expect((await ask(undefined, 1)).results).toHaveLength(1);
  });

  it('finds nothing when neither service does, and fails only when neither answers', async () => {
    expect((await search(none(first), none(second)).ask()).results).toEqual([]);
    expect((await search(none(first), new Error('down')).ask()).results).toEqual([]);
    await expect(search(new Error('down'), new Error('down')).ask()).rejects.toThrow(
      'The web search did not answer',
    );
  });

  it('keeps the key and the query out of its failure and its log', async () => {
    const telling = () =>
      Response.json({ error: { message: `${KEY} ${query}`, type: query } }, { status: 401 });
    const { ask, logged } = search(telling, () => new Response(`<p>${query}`, { status: 200 }));
    const failure = (await ask().catch((error: unknown) => error)) as Error;
    expect(failure).toBeInstanceOf(Error);
    expect(logged).toHaveLength(2);
    for (const text of [failure.stack, JSON.stringify(failure), String(failure.cause), ...logged]) {
      expect(text).not.toContain(KEY);
      expect(text).not.toContain(query);
    }
    expect(logged[0]).toContain('401');
  });

  it('does not dispatch or count a charge on a pre-cancelled request', async () => {
    const { ask, asked, logged } = search(first);
    await expect(ask(AbortSignal.abort())).rejects.toMatchObject({ charge: {} });
    expect(asked).toHaveLength(0);
    expect(logged).toEqual([]);
  });

  it('preserves a paid empty response when a later attempt fails, with no false failure log', async () => {
    const { ask, asked, logged } = search(none(first), new Error('down'));
    expect(await ask()).toEqual({
      results: [],
      charge: { chargeMicroUsd: 2_274, unstatedCharges: 1 },
    });
    expect(asked).toHaveLength(2);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('perplexity');
  });

  it('stops with its caller, without asking the second service', async () => {
    const stopping = new AbortController();
    const { ask, asked, logged } = search(
      ({ signal }: RequestInit) =>
        new Promise<Response>((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason));
          stopping.abort();
        }),
    );
    await expect(ask(stopping.signal)).rejects.toMatchObject({ charge: { unstatedCharges: 1 } });
    expect(asked).toHaveLength(1);
    expect(logged).toEqual([]);
  });
});

it('separates the delivered service charge from the sum of fallback attempts', async () => {
  const free = structuredClone(second);
  free.providerMetadata.gateway.cost = '0';
  expect(await search(none(first), free).ask()).toMatchObject({
    charge: { chargeMicroUsd: 2274 },
    paidResult: false,
  });
  expect(await search(none(first), second).ask()).toMatchObject({
    charge: { chargeMicroUsd: 8065 },
    paidResult: true,
  });
  const malformed = structuredClone(second);
  malformed.providerMetadata.gateway.cost = '0.25invalid';
  expect(await search(none(first), malformed).ask()).toMatchObject({
    charge: { chargeMicroUsd: 2274, unstatedCharges: 1 },
  });
});
