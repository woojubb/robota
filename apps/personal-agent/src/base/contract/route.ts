/** The personal agent's rules, bound to the shared page and server contract. */
import {
  del as sharedDel,
  get as sharedGet,
  post as sharedPost,
  put as sharedPut,
} from '@robota-sdk/service-kit/contract';

import type {
  IRoute as SharedRoute,
  IRouteRules as SharedRules,
  IShape,
  TBoundContract as SharedBoundContract,
  TContract as SharedContract,
  THandler as SharedHandler,
  THandlers as SharedHandlers,
  TMethod,
} from '@robota-sdk/service-kit/contract';

export { Answered, answers, takes } from '@robota-sdk/service-kit/contract';
export type { TMethod, TParams } from '@robota-sdk/service-kit/contract';

/** How a pause treats a route: reads count, work needs a permit, and settlement finishes admitted work. */
export type TAdmission = 'read' | 'work' | 'settles';

export interface IRouteRules extends SharedRules {
  readonly admission: TAdmission;
  /** Refused until the agent has started. */
  readonly needsAgent: boolean;
  /** A shutdown waits until it has answered. */
  readonly finishBeforeStop: boolean;
}

export type IRoute<P extends string = string, I = unknown, A = unknown> = SharedRoute<
  P,
  I,
  A,
  IRouteRules
>;

function rulesOf(method: TMethod, rules: Partial<IRouteRules> = {}): IRouteRules {
  return {
    admission: method === 'GET' ? 'read' : 'work',
    needsAgent: false,
    finishBeforeStop: false,
    successes: [200],
    ...rules,
  };
}

export const get = <P extends string, A, I = undefined>(
  path: P,
  answer: IShape<A>,
  query?: IShape<I>,
): IRoute<P, I, A> => sharedGet(path, answer, query, rulesOf('GET'));

export const post = <P extends string, A, I = undefined>(
  path: P,
  answer: IShape<A>,
  input?: IShape<I>,
  rules?: Partial<IRouteRules>,
): IRoute<P, I, A> => sharedPost(path, answer, input, rulesOf('POST', rules));

export const put = <P extends string, A, I = undefined>(
  path: P,
  answer: IShape<A>,
  input?: IShape<I>,
  rules?: Partial<IRouteRules>,
): IRoute<P, I, A> => sharedPut(path, answer, input, rulesOf('PUT', rules));

export const del = <P extends string, A, I = undefined>(
  path: P,
  answer: IShape<A>,
  input?: IShape<I>,
  rules?: Partial<IRouteRules>,
): IRoute<P, I, A> => sharedDel(path, answer, input, rulesOf('DELETE', rules));

export type TRoutes = Readonly<Record<string, IRoute>>;
export type TContract = SharedContract & Readonly<Record<string, TRoutes>>;
type TPersonalCall = { readonly origins: readonly string[] };
export type THandler<R> = SharedHandler<R, TPersonalCall>;
export type THandlers<R extends TRoutes> = SharedHandlers<R, TPersonalCall>;
export type TBoundContract<C extends TContract> = SharedBoundContract<C, TPersonalCall>;

export interface IRouteCall<TParam, TInput = undefined> {
  readonly params: TParam;
  readonly input: TInput;
  readonly origins: readonly string[];
}
