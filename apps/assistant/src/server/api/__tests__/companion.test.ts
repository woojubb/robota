import { expect, it } from 'vitest';

import { setting, SITE } from './setting';

it('pairs a local process to exactly one account without giving it a browser session', async () => {
  const s = setting();
  const alice = s.browser();
  const bob = s.browser();
  await alice.signIn('alice@example.org');
  await bob.signIn('bob@example.org');
  const issued = await alice.ask('POST /api/me/companion-pair-code', { body: {} });
  expect(issued.status).toBe(200);
  const code = issued.json['code'] as string;
  const post = (path: string, body: object, authorization?: string) => s.api(new Request(
    `${SITE}${path}`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(authorization ? { authorization } : {}),
      },
      body: JSON.stringify(body),
    },
  ));
  const claimed = await post('/api/companion/claim', { code, name: 'My Mac' });
  expect(claimed.status).toBe(200);
  const { id, token } = await claimed.json() as { id: string; token: string };
  expect((await post('/api/companion/claim', { code, name: 'Other' })).status).toBe(401);
  expect((await post('/api/companion/verify', {}, `Bearer ${token}`)).status).toBe(200);
  expect((await post('/api/companion/verify', {}, `Bearer ${code}`)).status).toBe(403);
  expect((await bob.ask('GET /api/me/companions')).json).toEqual({ companions: [] });
  const own = await alice.ask('GET /api/me/companions');
  expect(own.json).toMatchObject({ companions: [{ id, name: 'My Mac' }] });
  expect(JSON.stringify(own.json)).not.toContain(token);
  expect(s.world.logs.join(' ')).not.toContain(token);
  expect((await bob.ask(`DELETE /api/me/companions/${id}`)).status).toBe(200);
  expect((await post('/api/companion/verify', {}, `Bearer ${token}`)).status).toBe(200);
  expect((await alice.ask(`DELETE /api/me/companions/${id}`)).status).toBe(200);
  expect((await post('/api/companion/verify', {}, `Bearer ${token}`)).status).toBe(403);
});
