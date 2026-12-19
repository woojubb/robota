/**
 * The personal agent's API for its web UI, answered from the route table: each feature declares its
 * routes (what they take and answer, how the unit's pause treats them) and binds a handler to each, and
 * this module only finds the route a request names and runs it.
 *
 * A request names a route only when its method and every segment match: a path with a segment more or
 * less is no route. Where a fixed segment and a parameter could both match, the fixed one wins, at the
 * first segment where they differ. The handler is called in the same turn of the event loop as the
 * request, before anything is awaited, so what it must grab before waiting (a version, a lock) is grabbed.
 */
import { Answered } from '../contract/route.js';
import { RefusedError } from '../kernel/refused.js';

import type { ILoopbackGuiApiRequest, ILoopbackGuiApiResponse } from '@robota-sdk/agent-local-host';
import type { IRouteRules, TBoundContract, TContract, TMethod } from '../contract/route.js';

export type TApiRequest = ILoopbackGuiApiRequest;
export type TApiResponse = ILoopbackGuiApiResponse;
/**
 * The personal API: `origins` are the addresses the page that sent the request is served at, which the
 * server hands over with it and never reads from the request; none for a request that came another way.
 */
export type TPersonalApi = (
  request: TApiRequest,
  origins?: readonly string[],
) => Promise<TApiResponse>;

export interface IRouter {
  /**
   * The answer; a request that names no route is answered `not found`. The handler is called before this
   * returns. `origins` are the addresses the page that sent the request is served at.
   */
  answer(request: TApiRequest, origins?: readonly string[]): Promise<TApiResponse>;
  /** How the unit treats the route the request names; undefined when none is named. */
  rulesOf(request: TApiRequest): IRouteRules | undefined;
}

interface IBoundRoute {
  readonly method: TMethod;
  readonly segments: readonly string[];
  readonly rules: IRouteRules;
  readonly input?: (raw: unknown, params: Record<string, string>) => unknown;
  readonly run: (call: {
    params: Record<string, string>;
    input?: unknown;
    origins: readonly string[];
  }) => Promise<unknown>;
}

const isParameter = (segment: string): boolean => segment.startsWith(':');

/** 1 for a fixed segment, 0 for a parameter: compared from the first segment on, a fixed one wins. */
function specificity(route: IBoundRoute): readonly number[] {
  return route.segments.map((segment) => (isParameter(segment) ? 0 : 1));
}

function moreSpecific(a: IBoundRoute, b: IBoundRoute): boolean {
  const left = specificity(a);
  const right = specificity(b);
  for (let at = 0; at < left.length; at += 1) {
    if (left[at] !== right[at]) return (left[at] ?? 0) > (right[at] ?? 0);
  }
  return false;
}

function bind(contract: TContract, handlers: Readonly<Record<string, unknown>>): IBoundRoute[] {
  const bound: IBoundRoute[] = [];
  for (const [feature, routes] of Object.entries(contract)) {
    const featureHandlers = handlers[feature] as
      Record<string, Pick<IBoundRoute, 'input' | 'run'>> | undefined;
    for (const [name, declared] of Object.entries(routes)) {
      const handler = featureHandlers?.[name];
      if (handler === undefined) throw new Error(`No handler for ${feature}.${name}`);
      bound.push({
        method: declared.method,
        segments: declared.path.split('/'),
        rules: declared.rules,
        ...(handler.input !== undefined && { input: handler.input }),
        run: handler.run,
      });
    }
  }
  const taken = new Set<string>();
  for (const route of bound) {
    const key = `${route.method} ${route.segments.map((s) => (isParameter(s) ? ':' : s)).join('/')}`;
    if (taken.has(key)) throw new Error(`Two routes answer ${key}`);
    taken.add(key);
  }
  return bound;
}

function matches(route: IBoundRoute, request: TApiRequest): boolean {
  if (route.method !== request.method || route.segments.length !== request.segments.length)
    return false;
  return route.segments.every(
    (segment, at) => isParameter(segment) || segment === request.segments[at],
  );
}

const isPromise = (value: unknown): value is Promise<unknown> =>
  typeof value === 'object' && value !== null && 'then' in value;

const refused = (error: unknown): TApiResponse => {
  if (error instanceof RefusedError)
    return { status: error.status, body: { error: error.message, ...error.extra } };
  throw error;
};

/** A success: the answer itself, or the status a route that accepts more than one chose for it. */
const succeeded = (route: IBoundRoute, result: unknown): TApiResponse => {
  const { status, body } = result instanceof Answered ? result : new Answered(200, result);
  if (!route.rules.successes.includes(status))
    throw new Error(`A route answered ${status}, which it does not declare`);
  return { status, body };
};

export function createRouter<C extends TContract>(
  contract: C,
  handlers: TBoundContract<C>,
): IRouter {
  const routes = bind(contract, handlers);
  const find = (request: TApiRequest): IBoundRoute | undefined => {
    let best: IBoundRoute | undefined;
    for (const route of routes) {
      if (matches(route, request) && (best === undefined || moreSpecific(route, best)))
        best = route;
    }
    return best;
  };
  return {
    rulesOf: (request) => find(request)?.rules,
    answer(request, origins = []) {
      const route = find(request);
      if (route === undefined)
        return Promise.resolve({ status: 404, body: { error: 'not found' } });
      try {
        const params: Record<string, string> = {};
        route.segments.forEach((segment, at) => {
          if (isParameter(segment)) params[segment.slice(1)] = request.segments[at] ?? '';
        });
        const raw = request.method === 'GET' ? request.query : request.body;
        const taken = route.input?.(raw, params);
        const outcome =
          route.input === undefined
            ? route.run({ params, origins })
            : isPromise(taken)
              ? taken.then((input) => route.run({ params, input, origins }))
              : route.run({ params, input: taken, origins });
        return outcome.then(
          (result) => succeeded(route, result),
          (error: unknown) => refused(error),
        );
      } catch (error) {
        try {
          return Promise.resolve(refused(error));
        } catch (unexpected) {
          return Promise.reject(unexpected);
        }
      }
    },
  };
}
