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

it('keeps a paired service catalog and its grants inside the same account', async () => {
  const s = setting();
  const alice = s.browser();
  const bob = s.browser();
  await alice.signIn('alice@example.org');
  await bob.signIn('bob@example.org');
  const issued = await alice.ask('POST /api/me/companion-pair-code', { body: {} });
  const code = issued.json['code'] as string;
  const request = (path: string, body: object, token?: string) => s.api(new Request(
    `${SITE}${path}`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    },
  ));
  const claim = await request('/api/companion/claim', { code, name: 'My Mac' });
  const { token } = await claim.json() as { token: string };
  const service = await request('/api/companion/services', {
    alias: 'notes', displayName: 'My notes', manifestDigest: 'a'.repeat(64),
    tools: [{ name: 'search', description: 'Read notes', readOnly: true,
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }],
  }, token);
  expect(service.status).toBe(200);
  const saved = await service.json() as { service: { id: string; enabledTools: string[] } };
  expect(saved.service.enabledTools).toEqual([]);
  expect((await bob.ask('GET /api/me/companion-services')).json).toEqual({ services: [] });
  expect((await bob.ask(`PATCH /api/me/companion-services/${saved.service.id}`, {
    body: { enabledTools: ['search'] },
  })).status).toBe(404);
  expect((await request('/api/companion/jobs/claim', {}, 'person-1.invalid')).status).toBe(403);
  expect((await alice.ask(`PATCH /api/me/companion-services/${saved.service.id}`, {
    body: { enabledTools: ['search'] },
  })).status).toBe(200);
  expect((await alice.ask('GET /api/me/companion-services')).json['services'])
    .toMatchObject([{ id: saved.service.id, enabledTools: ['search'] }]);
  expect(JSON.stringify((await alice.ask('GET /api/me/export')).json)).not.toContain(token);
  expect(s.world.logs.join(' ')).not.toContain(token);
});
