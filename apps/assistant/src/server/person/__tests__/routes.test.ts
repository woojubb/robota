import { describe, expect, it } from 'vitest';

import { ROUTES } from '../../../shared/contract';
import { refuse } from '../feature';
import { createRouter } from '../routes';

describe('the routes', () => {
  const route = createRouter(
    {
      'GET /agenda': ROUTES['GET /agenda'],
      'DELETE /agenda/:id': ROUTES['DELETE /agenda/:id'],
      'GET /memories': ROUTES['GET /memories'],
    },
    {
      'GET /agenda': () => ({ entries: [] }),
      'DELETE /agenda/:id': ({ params }: { params: readonly string[] }) =>
        refuse(params[0] === 'a' ? 'not_found' : 'conflict'),
      'GET /memories': () => {
        throw new Error('a secret in a message');
      },
    },
    () => undefined,
  );
  const ask = (method: string, path: string) =>
    route({ method, path, query: {}, body: {}, session: 's' });

  it('answer by method and path, refusals by their code, and faults without their words', async () => {
    expect(await ask('GET', '/agenda')).toEqual({ status: 200, body: { entries: [] } });
    expect((await ask('DELETE', '/agenda/a')).status).toBe(404);
    expect((await ask('DELETE', '/agenda/b')).status).toBe(409);
    expect((await ask('PUT', '/agenda')).status).toBe(405);
    expect((await ask('GET', '/agenda/a/b')).status).toBe(404);
    expect(JSON.stringify(await ask('GET', '/memories'))).not.toContain('secret');
  });
});
