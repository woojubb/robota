import { describe, expect, it } from 'vitest';

import { answers, bindContract, createCaller, del, get, post, takes } from '../index';

import type { TBoundContract, TParams } from '../index';

const ROUTES = {
  all: get('things', answers<{ things: string[] }>()),
  named: get('things/:id', answers<{ name: string }>()),
  words: get('things/:id/words', answers<{ words: string[] }>()),
  remove: del(
    'things/:id',
    answers<{ removed: number }>(),
    takes<{ words: '0' | '1' }>(),
    undefined,
    'query',
  ),
  write: post('things', answers<{ id: string }>(), takes<{ name: string }>()),
};

describe('a route shared by a page and a service', () => {
  it('keeps the wire method, path, named parameters, query and body in its typed caller', async () => {
    const sent: unknown[] = [];
    const call = createCaller(async (...request) => {
      sent.push(request);
      return { removed: 1 };
    });
    await call(ROUTES.remove, { params: { id: 'a b' }, input: { words: '1' } });
    await call(ROUTES.write, { input: { name: 'Tea' } });
    expect(sent).toEqual([
      ['DELETE', 'things/a%20b?words=1', undefined, undefined],
      ['POST', 'things', { name: 'Tea' }, undefined],
    ]);
  });

  it('binds every handler and chooses a fixed segment before a named parameter', () => {
    const bound = bindContract(
      { things: ROUTES },
      { things: Object.fromEntries(Object.keys(ROUTES).map((name) => [name, name])) } as never,
    );
    expect(bound.find({ method: 'GET', path: '/things/a/words' })?.handler).toBe('words');
    expect(bound.find({ method: 'GET', path: '/things/a' })?.params).toEqual({ id: 'a' });
    expect(bound.find({ method: 'DELETE', path: '/things/a' })?.handler).toBe('remove');
    expect(bound.find({ method: 'PATCH', path: '/things/a' })).toBeUndefined();
    expect(bound.hasPath('/things/a')).toBe(true);
    expect(bound.hasPath('/things/a/extra')).toBe(false);
  });

  it('refuses a missing handler and two declarations that could answer the same request', () => {
    const answer = { run: async () => ({ name: 'x' }) };
    expect(() => bindContract({ things: { named: ROUTES.named } }, { things: {} } as never)).toThrow(
      'No handler for things.named',
    );
    expect(() =>
      bindContract(
        { things: { first: ROUTES.named, second: get('things/:other', answers<unknown>()) } },
        { things: { first: answer, second: answer } },
      ),
    ).toThrow('Two routes answer GET things/:');
  });

  it('requires the declared handlers, input check, parameter and answer at compile time', () => {
    const params: TParams<typeof ROUTES.named.path> = { id: 'a' };
    expect(params.id).toBe('a');
    // @ts-expect-error the path has no other parameter
    expect(params.other).toBeUndefined();

    const complete: TBoundContract<{ things: typeof ROUTES }> = {
      things: {
        all: { run: async () => ({ things: [] }) },
        named: { run: async ({ params: { id } }) => ({ name: id }) },
        words: { run: async () => ({ words: [] }) },
        remove: { input: (raw) => raw as { words: '0' | '1' }, run: async () => ({ removed: 1 }) },
        write: { input: (raw) => raw as { name: string }, run: async () => ({ id: 'a' }) },
      },
    };
    expect(complete.things.all).toBeDefined();

    // @ts-expect-error a declared handler is missing
    const missing: TBoundContract<{ things: typeof ROUTES }> = { things: { all: complete.things.all } };
    expect(missing).toBeDefined();
  });
});
