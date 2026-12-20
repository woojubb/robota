import { afterEach, expect, it, vi } from 'vitest';

import { PERSON_HEADER } from '../../../shared/contract';
import { WIRE } from '../../../shared/contract/__tests__/wire';
import { callAs } from '../client';

afterEach(() => void vi.unstubAllGlobals());

it('the page sends every request as it always did', async () => {
  const sent: unknown[] = [];
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
    const { method, body, headers } = init;
    sent.push([`${method} ${path}`, body, Object.fromEntries(new Headers(headers))]);
    return Promise.resolve(Response.json({}));
  });
  const call = callAs('p1') as (route: string, input: object) => Promise<unknown>;
  for (const [route, request, body] of WIRE) {
    const query = Object.fromEntries(
      new URL(request.split(' ')[1] ?? '', 'https://a.test').searchParams,
    );
    await call(route, {
      ...(route.includes(':id') ? { params: ['a_b-1'] } : {}),
      ...(Object.keys(query).length > 0 ? { query } : {}),
      ...(body && Object.keys(body).length > 0 ? { body } : {}),
    });
  }
  expect(sent).toEqual(
    WIRE.map(([, request, body]) => [
      request,
      body && JSON.stringify(body),
      { [PERSON_HEADER]: 'p1', ...(body ? { 'content-type': 'application/json' } : {}) },
    ]),
  );
});
