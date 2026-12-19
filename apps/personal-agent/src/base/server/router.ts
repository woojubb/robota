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
import { Answered, bindContract } from '@robota-sdk/service-kit/contract';
import { RefusedError } from '../kernel/refused.js';

import type { ILoopbackGuiApiRequest, ILoopbackGuiApiResponse } from '@robota-sdk/agent-local-host';
import type { IRouteRules, TBoundContract, TContract } from '../contract/route.js';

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

interface IRouteHandler {
  readonly input?: (raw: unknown, params: Record<string, string>) => unknown;
  readonly run: (call: {
    params: Record<string, string>;
    input?: unknown;
    origins: readonly string[];
  }) => Promise<unknown>;
}

const isPromise = (value: unknown): value is Promise<unknown> =>
  typeof value === 'object' && value !== null && 'then' in value;

const refused = (error: unknown): TApiResponse => {
  if (error instanceof RefusedError)
    return { status: error.status, body: { error: error.message, ...error.extra } };
  throw error;
};

/** A success: the answer itself, or the status a route that accepts more than one chose for it. */
const succeeded = (rules: IRouteRules, result: unknown): TApiResponse => {
  const { status, body } = result instanceof Answered ? result : new Answered(200, result);
  if (!rules.successes.includes(status))
    throw new Error(`A route answered ${status}, which it does not declare`);
  return { status, body };
};

export function createRouter<C extends TContract>(
  contract: C,
  handlers: TBoundContract<C>,
): IRouter {
  const bound = bindContract(contract, handlers);
  const find = (request: TApiRequest) => bound.find(request);
  return {
    rulesOf: (request) => find(request)?.route.rules as IRouteRules | undefined,
    answer(request, origins = []) {
      const match = find(request);
      if (match === undefined)
        return Promise.resolve({ status: 404, body: { error: 'not found' } });
      try {
        const handler = match.handler as IRouteHandler;
        const params = match.params as Record<string, string>;
        const raw = match.route.source === 'query' ? request.query : request.body;
        const taken = handler.input?.(raw, params);
        const outcome =
          handler.input === undefined
            ? handler.run({ params, origins })
            : isPromise(taken)
              ? taken.then((input) => handler.run({ params, input, origins }))
              : handler.run({ params, input: taken, origins });
        return outcome.then(
          (result) => succeeded(match.route.rules as IRouteRules, result),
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
