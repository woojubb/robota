/**
 * What the page and the server agree on, in one declaration per route: the method, the path with its
 * named parameters, what the route takes and what it answers, and how the unit's pause and stop treat it.
 * Pure types and a few builders; it imports nothing, so the page can read it as well as the server.
 *
 * `answers<T>()` and `takes<T>()` carry types only. A route declared here has to be answered by a handler
 * of exactly this shape, so a missing handler, a wrong parameter name or an unchecked body does not compile.
 */

export type TMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

/**
 * How the unit's pause treats a route: `read` is served and counted while the unit is paused, `work`
 * takes a permit and is refused while it is paused, and `settles` ends work that was already admitted, so
 * it is counted and never refused by a pause. Once the state is flushed every kind is refused.
 */
export type TAdmission = 'read' | 'work' | 'settles';

export interface IRouteRules {
  readonly admission: TAdmission;
  /** Refused until the agent has started: the route reaches what only a started agent holds. */
  readonly needsAgent: boolean;
  /** A shutdown waits until it has answered. */
  readonly finishBeforeStop: boolean;
  /** The statuses a success answers with; a route answers one of them, 200 unless it says otherwise. */
  readonly successes: readonly number[];
}

/** An answer that is a success with a status other than 200, such as a request that was accepted. */
export class Answered<T> {
  constructor(
    readonly status: number,
    readonly body: T,
  ) {}
}

export interface IRoute<TPath extends string = string, TInput = unknown, TAnswer = unknown> {
  readonly method: TMethod;
  /** Segments joined by `/`; a segment that starts with `:` is a named parameter. */
  readonly path: TPath;
  readonly rules: IRouteRules;
  /** Types only, never set. */
  readonly shape?: { readonly input: TInput; readonly answer: TAnswer };
}

export interface IShape<T> {
  readonly of?: T;
}

/** What a route takes: the body of a write, the query of a read. */
export const takes = <T>(): IShape<T> => ({});
/** What a route answers. */
export const answers = <T>(): IShape<T> => ({});

const route = (method: TMethod, path: string, rules: Partial<IRouteRules>): IRoute =>
  ({
    method,
    path,
    rules: {
      admission: method === 'GET' ? 'read' : 'work',
      needsAgent: false,
      finishBeforeStop: false,
      successes: [200],
      ...rules,
    },
  }) as IRoute;

export const get = <P extends string, A, I = undefined>(
  path: P,
  _answer: IShape<A>,
  _query?: IShape<I>,
): IRoute<P, I, A> => route('GET', path, {}) as IRoute<P, I, A>;

export const post = <P extends string, A, I = undefined>(
  path: P,
  _answer: IShape<A>,
  _input?: IShape<I>,
  rules: Partial<IRouteRules> = {},
): IRoute<P, I, A> => route('POST', path, rules) as IRoute<P, I, A>;

export const put = <P extends string, A, I = undefined>(
  path: P,
  _answer: IShape<A>,
  _input?: IShape<I>,
  rules: Partial<IRouteRules> = {},
): IRoute<P, I, A> => route('PUT', path, rules) as IRoute<P, I, A>;

export const del = <P extends string, A, I = undefined>(
  path: P,
  _answer: IShape<A>,
  _input?: IShape<I>,
  rules: Partial<IRouteRules> = {},
): IRoute<P, I, A> => route('DELETE', path, rules) as IRoute<P, I, A>;

/** The named parameters of a path, as the strings the request carries. */
export type TParams<P extends string> = P extends `${string}:${infer N}/${infer R}`
  ? { readonly [K in N]: string } & TParams<R>
  : P extends `${string}:${infer N}`
    ? { readonly [K in N]: string }
    : unknown;

/** The routes of one feature, by name. */
export type TRoutes = Readonly<Record<string, IRoute<string, unknown, unknown>>>;

/** The routes of every feature, by feature name. */
export type TContract = Readonly<Record<string, TRoutes>>;

export interface IRouteCall<TParam, TInput = undefined> {
  readonly params: TParam;
  readonly input: TInput;
  /** The addresses the person's browser reaches this agent at, which a sign-in may return to. */
  readonly origins: readonly string[];
}

/**
 * What answers a route: `run`, and for a route that takes input, `input`, which checks the request and
 * returns what it takes in the declared shape or refuses. It is given the raw body (or the query of a
 * read) and the path's parameters, and may look up what the parameters name before it reads the body,
 * so a thing that is not there is refused as not found before a body is refused as malformed.
 */
export type THandler<R> =
  R extends IRoute<infer P, infer I, infer A>
    ? [I] extends [undefined]
      ? { run(call: IRouteCall<TParams<P>>): Promise<A | Answered<A>> }
      : {
          input(raw: unknown, params: TParams<P>): I | Promise<I>;
          run(call: IRouteCall<TParams<P>, I>): Promise<A | Answered<A>>;
        }
    : never;

export type THandlers<R extends TRoutes> = { readonly [K in keyof R]: THandler<R[K]> };

/** A handler for every route of every feature a contract declares. */
export type TBoundContract<C extends TContract> = { readonly [F in keyof C]: THandlers<C[F]> };
