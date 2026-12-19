/**
 * How the page calls a route: the method, the path and what a call takes and answers all come from the
 * route's declaration, so a path or a shape is written once. It imports nothing but the route types, so
 * the page's build can carry it; how the request travels is the caller's `send`.
 */
import type { IRoute, TMethod, TParams } from './route.js';

/** Sends one request and resolves to the body it was answered with; a refusal is the sender's to throw. */
export type TSend = (
  method: TMethod,
  path: string,
  body: unknown,
  signal: AbortSignal | undefined,
) => Promise<unknown>;

/** The named values a call to a route with this path and input gives, and a signal that gives it up. */
export type TCallArgs<P extends string, I> = ([keyof TParams<P>] extends [never]
  ? { readonly params?: undefined }
  : { readonly params: TParams<P> }) &
  ([I] extends [undefined] ? { readonly input?: undefined } : { readonly input: I }) & {
    readonly signal?: AbortSignal;
  };

/** The path with each `:name` segment filled from the parameters. */
function pathOf(path: string, params: Readonly<Record<string, string>>): string {
  return path
    .split('/')
    .map((segment) =>
      segment.startsWith(':') ? encodeURIComponent(params[segment.slice(1)] ?? '') : segment,
    )
    .join('/');
}

/** What a read takes, as the query of its path; a value that is not given is left out. */
function queryOf(input: object): string {
  const parts = Object.entries(input as Readonly<Record<string, string | number | undefined>>)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  return parts.length === 0 ? '' : `?${parts.join('&')}`;
}

export function createCaller(send: TSend) {
  return async <P extends string, I, A>(
    route: IRoute<P, I, A>,
    args: TCallArgs<P, I>,
  ): Promise<A> => {
    const { params, input, signal } = args as {
      params?: Readonly<Record<string, string>>;
      input?: unknown;
      signal?: AbortSignal;
    };
    const read = route.method === 'GET';
    const path = pathOf(route.path, params ?? {});
    const answer = await send(
      route.method,
      read && input !== undefined ? `${path}${queryOf(input as object)}` : path,
      read ? undefined : input,
      signal,
    );
    return answer as A;
  };
}
