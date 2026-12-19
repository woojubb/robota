/**
 * What the route declarations promise at compile time: a handler that does not fit its route, a route
 * nobody answers, a parameter no path names and a body nobody checks are errors the compiler reports.
 * The `@ts-expect-error` lines are the proof: one that stops failing to compile fails the type check.
 */
import { describe, expect, it } from 'vitest';

import { answers, get, post, takes } from '../route.js';

import type { TBoundContract, THandlers, TParams } from '../route.js';

const ROUTES = {
  list: get('things', answers<{ readonly things: readonly string[] }>()),
  one: get('things/:thingId', answers<{ readonly thing: string }>()),
  rename: post(
    'things/:thingId/rename/:version',
    answers<{ readonly thing: string }>(),
    takes<{ readonly name: string }>(),
    { needsAgent: true, finishBeforeStop: true },
  ),
};
const CONTRACT = { things: ROUTES } as const;

describe('the route declarations', () => {
  it('give each route the rules its kind and its options say', () => {
    expect(ROUTES.list.rules).toEqual({
      admission: 'read',
      needsAgent: false,
      finishBeforeStop: false,
      successes: [200],
    });
    expect(ROUTES.rename.rules).toEqual({
      admission: 'work',
      needsAgent: true,
      finishBeforeStop: true,
      successes: [200],
    });
  });

  it('name the parameters of a path as the strings a handler is given', () => {
    const named: TParams<typeof ROUTES.rename.path> = { thingId: 'a', version: '2' };
    expect(named.version).toBe('2');
    // @ts-expect-error a parameter no path names is not there
    expect(named.id).toBeUndefined();
  });

  it('require a handler of the declared shape for every route of every feature', () => {
    const handlers: TBoundContract<typeof CONTRACT> = {
      things: {
        list: { run: async () => ({ things: [] }) },
        one: { run: async ({ params }) => ({ thing: params.thingId }) },
        rename: {
          input: (raw) => ({ name: String((raw as { name?: unknown }).name) }),
          run: async ({ params, input }) => ({ thing: `${params.thingId}:${input.name}` }),
        },
      },
    };
    expect(Object.keys(handlers.things)).toEqual(['list', 'one', 'rename']);

    // @ts-expect-error a route nobody answers
    const missing: THandlers<typeof ROUTES> = { list: { run: async () => ({ things: [] }) } };
    expect(missing).toBeDefined();

    // @ts-expect-error a feature nobody bound
    const unbound: TBoundContract<typeof CONTRACT> = {};
    expect(unbound).toBeDefined();

    const wrongAnswer: THandlers<typeof ROUTES> = {
      // @ts-expect-error an answer of another shape
      list: { run: async () => ({ items: [] }) },
      one: { run: async () => ({ thing: 'a' }) },
      rename: { input: () => ({ name: 'n' }), run: async () => ({ thing: 'a' }) },
    };
    expect(wrongAnswer).toBeDefined();

    const unchecked: THandlers<typeof ROUTES> = {
      list: { run: async () => ({ things: [] }) },
      one: { run: async () => ({ thing: 'a' }) },
      // @ts-expect-error a route that takes a body needs the check of it
      rename: { run: async () => ({ thing: 'a' }) },
    };
    expect(unchecked).toBeDefined();

    const wrongParameter: THandlers<typeof ROUTES> = {
      list: { run: async () => ({ things: [] }) },
      // @ts-expect-error a parameter the path does not name
      one: { run: async ({ params }) => ({ thing: params.id }) },
      rename: { input: () => ({ name: 'n' }), run: async () => ({ thing: 'a' }) },
    };
    expect(wrongParameter).toBeDefined();
  });
});
