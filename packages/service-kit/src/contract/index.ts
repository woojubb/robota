/** A route declaration shared by a page and the service that answers it. */
export type TMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type TInputSource = 'query' | 'body';

/** The only rule every service has in common. */
export interface IRouteRules {
  readonly successes: readonly number[];
}

/** A successful answer with a status other than the usual 200. */
export class Answered<T> {
  readonly status: number;
  readonly body: T;

  constructor(status: number, body: T) {
    this.status = status;
    this.body = body;
  }
}

export interface IShape<T> {
  readonly of?: T;
}

/** These builders carry types only; the server still checks untrusted input. */
export const takes = <T>(): IShape<T> => ({});
export const answers = <T>(): IShape<T> => ({});

export interface IRoute<
  P extends string = string,
  I = unknown,
  A = unknown,
  R extends IRouteRules = IRouteRules,
  S extends TInputSource = TInputSource,
> {
  readonly method: TMethod;
  /** Segments joined by `/`; `:name` is a named parameter. */
  readonly path: P;
  readonly source: S;
  readonly rules: R;
  /** Types only, never set. */
  readonly shape?: { readonly input: I; readonly answer: A };
}

function route<P extends string, I, A, R extends IRouteRules, S extends TInputSource>(
  method: TMethod,
  path: P,
  source: S,
  rules?: R,
): IRoute<P, I, A, R, S> {
  return {
    method,
    path,
    source,
    rules: (rules ?? { successes: [200] }) as R,
  };
}

export const get = <P extends string, A, I = undefined, R extends IRouteRules = IRouteRules>(
  path: P,
  _answer: IShape<A>,
  _query?: IShape<I>,
  rules?: R,
): IRoute<P, I, A, R, 'query'> => route('GET', path, 'query', rules);

export const post = <
  P extends string,
  A,
  I = undefined,
  R extends IRouteRules = IRouteRules,
  S extends TInputSource = 'body',
>(
  path: P,
  _answer: IShape<A>,
  _input?: IShape<I>,
  rules?: R,
  source?: S,
): IRoute<P, I, A, R, S> => route('POST', path, source ?? ('body' as S), rules);

export const put = <
  P extends string,
  A,
  I = undefined,
  R extends IRouteRules = IRouteRules,
  S extends TInputSource = 'body',
>(
  path: P,
  _answer: IShape<A>,
  _input?: IShape<I>,
  rules?: R,
  source?: S,
): IRoute<P, I, A, R, S> => route('PUT', path, source ?? ('body' as S), rules);

export const patch = <
  P extends string,
  A,
  I = undefined,
  R extends IRouteRules = IRouteRules,
  S extends TInputSource = 'body',
>(
  path: P,
  _answer: IShape<A>,
  _input?: IShape<I>,
  rules?: R,
  source?: S,
): IRoute<P, I, A, R, S> => route('PATCH', path, source ?? ('body' as S), rules);

export const del = <
  P extends string,
  A,
  I = undefined,
  R extends IRouteRules = IRouteRules,
  S extends TInputSource = 'body',
>(
  path: P,
  _answer: IShape<A>,
  _input?: IShape<I>,
  rules?: R,
  source?: S,
): IRoute<P, I, A, R, S> => route('DELETE', path, source ?? ('body' as S), rules);

/** The named parameters of a path, as strings carried by the request. */
export type TParams<P extends string> = P extends `${string}:${infer N}/${infer Rest}`
  ? { readonly [K in N]: string } & TParams<Rest>
  : P extends `${string}:${infer N}`
    ? { readonly [K in N]: string }
    : unknown;

export type TRoutes = Readonly<Record<string, IRoute>>;
export type TContract = Readonly<Record<string, TRoutes>>;

export type IRouteCall<P extends string, I, Extra extends object = object> = {
  readonly params: TParams<P>;
  readonly input: I;
} & Extra;

/** A route with input requires a check before its handler runs. */
export type THandler<R, Extra extends object = object> =
  R extends IRoute<infer P, infer I, infer A>
    ? [I] extends [undefined]
      ? { run(call: IRouteCall<P, undefined, Extra>): Promise<A | Answered<A>> }
      : {
          input(raw: unknown, params: TParams<P>): I | Promise<I>;
          run(call: IRouteCall<P, I, Extra>): Promise<A | Answered<A>>;
        }
    : never;

export type THandlers<R extends TRoutes, Extra extends object = object> = {
  readonly [K in keyof R]: THandler<R[K], Extra>;
};
export type TBoundContract<C extends TContract, Extra extends object = object> = {
  readonly [F in keyof C]: THandlers<C[F], Extra>;
};

/** The shape of a request that a route finder needs. The host owns every other field. */
export interface IRouteRequest {
  readonly method: string;
  readonly path: string;
  /** A host that decoded each URL segment before joining the path may keep the original boundaries. */
  readonly segments?: readonly string[];
  readonly query: unknown;
  readonly body: unknown;
}

export interface IRouteMatch {
  readonly route: IRoute;
  readonly handler: unknown;
  readonly params: Readonly<Record<string, string>>;
}

interface IBoundRoute {
  readonly route: IRoute;
  readonly handler: unknown;
  readonly segments: readonly string[];
}

const segmentsOf = (path: string): string[] => {
  const withoutFirstSlash = path.startsWith('/') ? path.slice(1) : path;
  return withoutFirstSlash === '' ? [] : withoutFirstSlash.split('/');
};
const isParameter = (segment: string): boolean => segment.startsWith(':');

function moreSpecific(left: IBoundRoute, right: IBoundRoute): boolean {
  for (let at = 0; at < left.segments.length; at += 1) {
    const a = isParameter(left.segments[at] ?? '') ? 0 : 1;
    const b = isParameter(right.segments[at] ?? '') ? 0 : 1;
    if (a !== b) return a > b;
  }
  return false;
}

/**
 * Bind one handler to each declared route and find the best matching method and path. The host decides
 * how to check the input, answer failures, and treat a path named with another method.
 */
export function bindContract<C extends TContract>(
  contract: C,
  handlers: { readonly [F in keyof C]: { readonly [K in keyof C[F]]: unknown } },
  validParam: (name: string, value: string) => boolean = () => true,
) {
  const bound: IBoundRoute[] = [];
  const taken = new Set<string>();
  for (const [feature, routes] of Object.entries(contract)) {
    const featureHandlers = (
      handlers as Readonly<Record<string, Readonly<Record<string, unknown>>>>
    )[feature];
    for (const [name, declared] of Object.entries(routes)) {
      const handler = featureHandlers?.[name];
      if (handler === undefined) throw new Error(`No handler for ${feature}.${name}`);
      const segments = segmentsOf(declared.path);
      const key = `${declared.method} ${segments.map((part) => (isParameter(part) ? ':' : part)).join('/')}`;
      if (taken.has(key)) throw new Error(`Two routes answer ${key}`);
      taken.add(key);
      bound.push({ route: declared, handler, segments });
    }
  }

  const matches = (row: IBoundRoute, path: readonly string[]): boolean =>
    row.segments.length === path.length &&
    row.segments.every((segment, at) =>
      isParameter(segment) ? validParam(segment.slice(1), path[at] ?? '') : segment === path[at],
    );
  const find = (
    request: Pick<IRouteRequest, 'method' | 'path' | 'segments'>,
  ): IRouteMatch | undefined => {
    const path = request.segments ?? segmentsOf(request.path);
    let best: IBoundRoute | undefined;
    for (const row of bound)
      if (
        row.route.method === request.method &&
        matches(row, path) &&
        (best === undefined || moreSpecific(row, best))
      )
        best = row;
    if (best === undefined) return undefined;
    const params: Record<string, string> = {};
    best.segments.forEach((segment, at) => {
      if (isParameter(segment)) params[segment.slice(1)] = path[at] ?? '';
    });
    return { route: best.route, handler: best.handler, params };
  };
  const hasPath = (path: string): boolean => {
    const segments = segmentsOf(path);
    return bound.some((row) => matches(row, segments));
  };
  return { find, hasPath };
}

/** The transport is the page's choice; only route filling belongs here. */
export type TSend = (
  method: TMethod,
  path: string,
  body: unknown,
  signal: AbortSignal | undefined,
) => Promise<unknown>;

export type TCallArgs<P extends string, I> = ([keyof TParams<P>] extends [never]
  ? { readonly params?: undefined }
  : { readonly params: TParams<P> }) &
  ([I] extends [undefined] ? { readonly input?: undefined } : { readonly input: I }) & {
    readonly signal?: AbortSignal;
  };

function pathOf(path: string, params: Readonly<Record<string, string>>): string {
  return path
    .split('/')
    .map((segment) =>
      isParameter(segment) ? encodeURIComponent(params[segment.slice(1)] ?? '') : segment,
    )
    .join('/');
}

function queryOf(input: object): string {
  const parts = Object.entries(input as Readonly<Record<string, string | number | undefined>>)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  return parts.length === 0 ? '' : `?${parts.join('&')}`;
}

export function createCaller(send: TSend, encodeQuery: (input: object) => string = queryOf) {
  return async <P extends string, I, A>(
    route: IRoute<P, I, A>,
    args: TCallArgs<P, I>,
  ): Promise<A> => {
    const { params, input, signal } = args as {
      params?: Readonly<Record<string, string>>;
      input?: unknown;
      signal?: AbortSignal;
    };
    const path = pathOf(route.path, params ?? {});
    const query =
      route.source === 'query' && input !== undefined ? encodeQuery(input as object) : '';
    const answer = await send(
      route.method,
      `${path}${query}`,
      route.source === 'body' ? input : undefined,
      signal,
    );
    return answer as A;
  };
}
