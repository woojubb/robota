/** The page's calls to the server, typed by the contract. */
import { createCaller, type IRoute } from '@robota-sdk/service-kit/contract';
import { ask, CallError, failureOf as codeOf } from '@robota-sdk/service-kit/web';

import {
  PERSON_HEADER,
  ROUTES,
  type IRoutes,
  type IStart,
  type TErrorCode,
  type TRouteName,
} from '../../shared/contract';

export { ask, CallError };
/** Why a request did not work: the server's code, or `offline` when it was never answered. */
export type TFailure = TErrorCode | 'offline';
export const failureOf = codeOf as (error: unknown) => TFailure;

type TInput<K extends TRouteName> = {
  params?: readonly string[];
  signal?: AbortSignal;
} & (IRoutes[K]['body'] extends undefined ? { body?: undefined } : { body: IRoutes[K]['body'] }) &
  (Record<string, never> extends IRoutes[K]['query']
    ? { query?: undefined }
    : { query: Partial<IRoutes[K]['query']> });

export type TCall = <K extends TRouteName>(
  route: K,
  ...input: undefined extends IRoutes[K]['body'] ? [TInput<K>?] : [TInput<K>]
) => Promise<IRoutes[K]['answer']>;

/** Everything of the person who is signed in now, and who that is. */
export async function readStart(): Promise<IStart & { requestedAt: number }> {
  const requestedAt = performance.now();
  return { ...(await ask<IStart>('GET', '/me/start')), requestedAt };
}

/** Says for whom this page was opened, where a request changes or reads something of theirs. */
export const namedAs = (person: string) => ({ [PERSON_HEADER]: person });

/** The calls of a page that was opened for this person; for anybody else the server refuses them. */
export const callAs = (person: string): TCall => {
  const caller = createCaller(
    (method, path, body, signal) =>
      ask(method, `/me${path}`, {
        headers: namedAs(person),
        // A tab may close or freeze just after asking to end its private browser.
        keepalive:
          path === '/remote-browser' &&
          !!body &&
          typeof body === 'object' &&
          'action' in body &&
          body.action === 'stop',
        ...(body === undefined ? {} : { body }),
        ...(signal ? { signal } : {}),
      }),
    (input) => {
      const query = new URLSearchParams(input as Record<string, string>).toString();
      return query ? `?${query}` : '';
    },
  ) as unknown as (
    route: IRoute,
    args: { params: Record<string, string>; input: unknown; signal?: AbortSignal },
  ) => Promise<unknown>;
  return (route, ...[input]) => {
    const declared = ROUTES[route];
    const names = declared.path.split('/').filter((segment) => segment.startsWith(':'));
    const params = Object.fromEntries(
      names.map((name, at) => [name.slice(1), input?.params?.[at] ?? '']),
    );
    return caller(declared, {
      params,
      input: declared.source === 'query' ? input?.query : input?.body,
      ...(input?.signal ? { signal: input.signal } : {}),
    }) as ReturnType<TCall>;
  };
};
