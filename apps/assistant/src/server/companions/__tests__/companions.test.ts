import { describe, expect, it } from 'vitest';

import { stage } from '../../__tests__/stage';

interface IPair { code: string; expiresAt: string }
interface IClaim { id: string; token: string }

describe('a local companion pairing', () => {
  it('consumes one short-lived code, survives a restart and revokes only its own token', async () => {
    const desk = stage();
    const issued = await desk.request<IPair>('POST /companion-pair-code');
    expect(issued.status).toBe(200);
    expect(issued.body.code).toMatch(/^person-1\.[A-Za-z0-9_-]{43}$/u);
    const claim = await desk.request<IClaim>('POST /companion-claim', {
      body: { code: issued.body.code, name: 'My Mac' }, session: '',
    });
    expect(claim.status).toBe(200);
    expect(claim.body.token).not.toBe(issued.body.code);
    expect((await desk.request('POST /companion-claim', {
      body: { code: issued.body.code, name: 'Another Mac' }, session: '',
    })).status).toBe(401);
    desk.restart();
    expect((await desk.request('POST /companion-verify', {
      body: { token: claim.body.token }, session: '',
    })).body).toEqual({ paired: true });
    const listed = await desk.request<{ companions: { id: string; name: string; lastSeenAt: string }[] }>(
      'GET /companions',
    );
    expect(listed.body.companions).toMatchObject([{ id: claim.body.id, name: 'My Mac' }]);
    expect(JSON.stringify(listed.body)).not.toContain(claim.body.token);
    const exported = await desk.request('GET /export');
    expect(JSON.stringify(exported.body)).not.toContain(claim.body.token);
    expect(JSON.stringify(exported.body)).not.toContain(issued.body.code);
    expect((await desk.request(`DELETE /companions/${claim.body.id}`)).status).toBe(200);
    expect((await desk.request('POST /companion-verify', {
      body: { token: claim.body.token }, session: '',
    })).status).toBe(403);
  });

  it('replaces an unclaimed code, expires it and rejects browser sessions on bearer routes', async () => {
    const desk = stage();
    const first = (await desk.request<IPair>('POST /companion-pair-code')).body;
    const second = (await desk.request<IPair>('POST /companion-pair-code')).body;
    expect(first.code).not.toBe(second.code);
    expect((await desk.request('POST /companion-claim', {
      body: { code: first.code, name: 'Mac' }, session: '',
    })).status).toBe(401);
    expect((await desk.request('POST /companion-claim', {
      body: { code: second.code, name: 'Mac' },
    })).status).toBe(403);
    await desk.until(Date.parse(second.expiresAt));
    expect((await desk.request('POST /companion-claim', {
      body: { code: second.code, name: 'Mac' }, session: '',
    })).status).toBe(401);
    expect((await desk.request('POST /companion-pair-code', { session: '' })).status).toBe(403);
  });
});
