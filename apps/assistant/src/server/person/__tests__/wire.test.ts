import { expect, it } from 'vitest';

import { ROUTES } from '../../../shared/contract';
import { WIRE } from '../../../shared/contract/__tests__/wire';
import { stage } from '../../__tests__/stage';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
/** What a person's object is asked, without the query: `GET /agenda`. */
const asked = WIRE.map(([, sent]) => sent.replace('/api/me', '').replace(/\?.*/u, ''));
const paths = [...new Set(asked.map((route) => route.split(' ')[1] ?? ''))];
const UNKNOWN = { error: { code: 'not_found', message: 'not_found' } };

it('declares exactly the requests recorded before the route move', () => {
  expect(
    Object.entries(ROUTES).map(([name, route]) => [name, `${route.method} ${route.path}`]),
  ).toEqual(WIRE.map(([name]) => [name, name]));
});

it('every request of a page is answered, the same path with another method is a 405', async () => {
  const s = stage();
  for (const path of paths)
    for (const method of METHODS) {
      const { status, body } = await s.request(`${method} ${path}`);
      const answered = asked.includes(`${method} ${path}`);
      if (answered) expect([method, path, status]).not.toEqual([method, path, 405]);
      else expect([method, path, status, body]).toEqual([method, path, 405, UNKNOWN]);
    }
});

it('a path that is none is a 404, also one that only nearly is', async () => {
  const s = stage();
  for (const path of [
    '/',
    '/nothing',
    '/agenda/',
    '//agenda',
    '/agenda/a/b',
    '/agenda/a%20b',
    '/agenda/a.b',
    `/agenda/${'a'.repeat(65)}`,
    '/turns//stop',
    '/turns/a/stop/',
    '/turns/a/start',
    '/Agenda',
    '/memories/a/words/b',
    '/constructor',
  ])
    for (const method of METHODS)
      expect([method, path, await s.request(`${method} ${path}`)]).toEqual([
        method,
        path,
        { status: 404, body: UNKNOWN },
      ]);
  // As long as a name may be.
  expect((await s.request(`PUT /agenda/${'a'.repeat(64)}`)).status).toBe(405);
});
