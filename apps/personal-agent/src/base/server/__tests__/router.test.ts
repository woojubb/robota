/**
 * How the router finds the route a request names and runs it: the segments have to match exactly, a fixed
 * segment beats a parameter where both fit, the handler is called before anything is awaited, and a
 * refusal is answered with the status it carries.
 */
import { describe, expect, it } from 'vitest';

import { Answered, answers, get, post, put, takes } from '../../contract/route.js';
import { RefusedError } from '../../kernel/refused.js';
import { createRouter } from '../router.js';

import type { TApiRequest } from '../router.js';

const request = (method: string, path: string, body?: unknown, query = ''): TApiRequest => ({
  method,
  path: `/${path}`,
  segments: path === '' ? [] : path.split('/'),
  query: new URLSearchParams(query),
  body,
});

const ROUTES = {
  list: get('cases', answers<{ readonly via: string }>()),
  reactions: get('cases/reactions', answers<{ readonly via: string }>()),
  one: get('cases/:caseId', answers<{ readonly via: string; readonly id: string }>()),
  connector: get('cases/:caseId/connector', answers<{ readonly via: string }>()),
  fixed: get('cases/mine/connector', answers<{ readonly via: string }>()),
  say: post(
    'cases/:caseId/say',
    answers<{ readonly said: string }>(),
    takes<{ readonly text: string }>(),
  ),
  keep: put('cases/:caseId/say', answers<{ readonly kept: true }>()),
  start: post('cases/:caseId/start', answers<{ readonly ok: true }>(), undefined, {
    needsAgent: true,
    finishBeforeStop: true,
  }),
};

function build(log: string[] = []) {
  return createRouter(
    { cases: ROUTES },
    {
      cases: {
        list: { run: async () => ({ via: 'list' }) },
        reactions: { run: async () => ({ via: 'reactions' }) },
        one: { run: async ({ params }) => ({ via: 'one', id: params.caseId }) },
        connector: { run: async () => ({ via: 'connector' }) },
        fixed: { run: async () => ({ via: 'fixed' }) },
        say: {
          // The thing is looked up before the words are read, as a person who names a missing thing is told so first.
          async input(raw, params) {
            log.push(`input ${params.caseId}`);
            if (params.caseId === 'missing') throw new RefusedError('no such case', 404);
            const text = (raw as { text?: unknown }).text;
            if (typeof text !== 'string') throw new RefusedError('text must be a string');
            return { text };
          },
          run: async ({ input }) => {
            log.push('run');
            return { said: input.text };
          },
        },
        keep: { run: async () => ({ kept: true as const }) },
        start: { run: async () => ({ ok: true as const }) },
      },
    },
  );
}

describe('the router', () => {
  it('answers a fixed segment before a parameter that could also fit, at the first segment they differ', async () => {
    const router = build();
    const via = async (path: string) => (await router.answer(request('GET', path)))?.body;
    expect(await via('cases/reactions')).toEqual({ via: 'reactions' });
    expect(await via('cases/abc')).toEqual({ via: 'one', id: 'abc' });
    expect(await via('cases/abc/connector')).toEqual({ via: 'connector' });
    expect(await via('cases/mine/connector')).toEqual({ via: 'fixed' });
    expect(
      (await router.answer({ ...request('GET', 'cases/a/b'), segments: ['cases', 'a/b'] })).body,
    ).toEqual({ via: 'one', id: 'a/b' });
  });

  it('names no route when a segment is missing or left over, or when the method is not the route’s', async () => {
    const router = build();
    const unnamed = async (method: string, path: string) =>
      (await router.answer(request(method, path))).status;
    expect(await unnamed('GET', 'cases/abc/connector/extra')).toBe(404);
    expect(await unnamed('GET', 'cases/reactions/extra')).toBe(404);
    expect(await unnamed('GET', '')).toBe(404);
    expect(await unnamed('GET', 'elsewhere')).toBe(404);
    expect(await unnamed('DELETE', 'cases')).toBe(404);
    expect(await unnamed('POST', 'cases')).toBe(404);
    expect(await router.answer(request('GET', 'elsewhere'))).toEqual({
      status: 404,
      body: { error: 'not found' },
    });
    expect(router.rulesOf(request('GET', 'cases/abc/connector/extra'))).toBeUndefined();
  });

  it('tells how the unit treats the route a request names, without running it', () => {
    const router = build();
    expect(router.rulesOf(request('GET', 'cases'))).toEqual({
      admission: 'read',
      needsAgent: false,
      finishBeforeStop: false,
      successes: [200],
    });
    expect(router.rulesOf(request('POST', 'cases/a/start'))).toEqual({
      admission: 'work',
      needsAgent: true,
      finishBeforeStop: true,
      successes: [200],
    });
    expect(router.rulesOf(request('PUT', 'cases/a/say'))?.admission).toBe('work');
  });

  it('calls a handler before it returns, so what the handler must grab before waiting is grabbed', () => {
    const seen: string[] = [];
    const router = createRouter(
      { cases: { start: ROUTES.start } },
      {
        cases: {
          start: {
            run: async () => {
              seen.push('called');
              return { ok: true as const };
            },
          },
        },
      },
    );
    const answered = router.answer(request('POST', 'cases/a/start'));
    expect(seen).toEqual(['called']);
    return expect(answered).resolves.toEqual({ status: 200, body: { ok: true } });
  });

  it('checks what the path names before the words of the body, and runs only what was accepted', async () => {
    const log: string[] = [];
    const router = build(log);
    const say = (id: string, body: unknown) =>
      router.answer(request('POST', `cases/${id}/say`, body));
    expect(await say('missing', {})).toEqual({ status: 404, body: { error: 'no such case' } });
    expect(await say('abc', {})).toEqual({ status: 400, body: { error: 'text must be a string' } });
    expect(log).toEqual(['input missing', 'input abc']);
    expect(await say('abc', { text: 'hi' })).toEqual({ status: 200, body: { said: 'hi' } });
    expect(log).toEqual(['input missing', 'input abc', 'input abc', 'run']);
  });

  it('hands a read its query, a write its body, and answers a refusal with the status it carries', async () => {
    const seen: unknown[] = [];
    const find = get('find', answers<{ readonly q: string }>(), takes<{ readonly q: string }>());
    const drop = post(
      'drop',
      answers<{ readonly dropped: true }>(),
      takes<{ readonly why: string }>(),
    );
    const router = createRouter(
      { cases: { find, drop } },
      {
        cases: {
          find: {
            input: (raw) => {
              seen.push(raw);
              return { q: (raw as URLSearchParams).get('q') ?? '' };
            },
            run: async ({ input }) => ({ q: input.q }),
          },
          drop: {
            input: (raw) => {
              seen.push(raw);
              throw new RefusedError('not today', 409);
            },
            run: async () => ({ dropped: true as const }),
          },
        },
      },
    );
    expect(await router.answer(request('GET', 'find', undefined, 'q=tea'))).toEqual({
      status: 200,
      body: { q: 'tea' },
    });
    expect(await router.answer(request('POST', 'drop', { why: 'x' }))).toEqual({
      status: 409,
      body: { error: 'not today' },
    });
    expect(seen[1]).toEqual({ why: 'x' });
  });

  it('lets an error that is no refusal reach the caller, from a handler or from its check', async () => {
    const broken = get('broken', answers<{ readonly ok: true }>());
    const checked = post('checked', answers<{ readonly ok: true }>(), takes<{ readonly a: 1 }>());
    const router = createRouter(
      { cases: { broken, checked } },
      {
        cases: {
          broken: {
            run: async () => {
              throw new Error('disk failure');
            },
          },
          checked: {
            input: () => {
              throw new TypeError('bug in the check');
            },
            run: async () => ({ ok: true as const }),
          },
        },
      },
    );
    await expect(router.answer(request('GET', 'broken'))).rejects.toThrow('disk failure');
    await expect(router.answer(request('POST', 'checked', {}))).rejects.toThrow('bug in the check');
  });

  it('answers a success with the status its route declares, and puts what a refusal carries beside its reason', async () => {
    const accept = post(
      'accept',
      answers<{ readonly id: string }>(),
      takes<{ readonly keep: boolean }>(),
      {
        successes: [200, 201, 202],
      },
    );
    const router = createRouter(
      { cases: { accept } },
      {
        cases: {
          accept: {
            input: (raw) => raw as { readonly keep: boolean },
            async run({ input }) {
              if (input.keep === undefined)
                throw new RefusedError('Another one is waiting', 409, { waiting: 'abc' });
              return input.keep ? new Answered(201, { id: 'new' }) : new Answered(204, { id: 'x' });
            },
          },
        },
      },
    );
    expect(await router.answer(request('POST', 'accept', { keep: true }))).toEqual({
      status: 201,
      body: { id: 'new' },
    });
    expect(await router.answer(request('POST', 'accept', {}))).toEqual({
      status: 409,
      body: { error: 'Another one is waiting', waiting: 'abc' },
    });
    await expect(router.answer(request('POST', 'accept', { keep: false }))).rejects.toThrow(
      'which it does not declare',
    );
  });

  it('refuses two routes that answer the same request, and a route no handler answers', () => {
    const twice = {
      first: get('same/:one', answers<{ readonly ok: true }>()),
      second: get('same/:two', answers<{ readonly ok: true }>()),
    };
    const answer = { run: async () => ({ ok: true as const }) };
    expect(() =>
      createRouter({ cases: twice }, { cases: { first: answer, second: answer } }),
    ).toThrow('Two routes answer GET same/:');
    expect(() => createRouter({ cases: { first: twice.first } }, { cases: {} } as never)).toThrow(
      'No handler for cases.first',
    );
  });
});
