/** The page's calls to the server, typed by the contract. */
import {
  PERSON_HEADER,
  type IErrorBody,
  type IRoutes,
  type IStart,
  type TErrorCode,
  type TRouteName,
} from '../../shared/contract';

/** A refusal by its code; `offline` when no answer came. */
export class CallError extends Error {
  constructor(readonly code: TErrorCode | 'offline') {
    super(code);
    this.name = 'CallError';
  }
}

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

/** One request below `/api`. The server's refusals arrive as `CallError`. */
export async function ask<T>(
  method: string,
  path: string,
  options: { body?: unknown; signal?: AbortSignal; headers?: Record<string, string> } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      ...(options.signal ? { signal: options.signal } : {}),
      headers: {
        ...options.headers,
        ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
      },
      // Browsers send an empty body where there is none, and an empty body is no JSON.
      ...(method === 'GET' ? {} : { body: JSON.stringify(options.body ?? {}) }),
    });
  } catch {
    throw new CallError('offline');
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok)
    throw new CallError((body as IErrorBody | undefined)?.error?.code ?? 'unavailable');
  return body as T;
}

/** Everything of the person who is signed in now, and who that is. */
export const readStart = (): Promise<IStart> => ask('GET', '/me/start');

/** Says for whom this page was opened, where a request changes or reads something of theirs. */
export const namedAs = (person: string) => ({ [PERSON_HEADER]: person });

/** The calls of a page that was opened for this person; for anybody else the server refuses them. */
export const callAs =
  (person: string): TCall =>
  (route, ...[input]) => {
    const [method = 'GET', path = ''] = route.split(' ');
    const params = [...(input?.params ?? [])];
    const filled = path.replace(/:id/gu, () => encodeURIComponent(params.shift() ?? ''));
    const query = new URLSearchParams(
      input?.query as Record<string, string> | undefined,
    ).toString();
    return ask(method, `/me${filled}${query ? `?${query}` : ''}`, {
      headers: namedAs(person),
      ...(input?.body === undefined ? {} : { body: input.body }),
      ...(input?.signal ? { signal: input.signal } : {}),
    });
  };
