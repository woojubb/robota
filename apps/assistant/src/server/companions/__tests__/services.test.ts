import { describe, expect, it } from 'vitest';
import { PlatformApiError } from '@robota-sdk/agent-platform/client';
import { outputsOf } from '@robota-sdk/agent-platform-robota/testing';

import type { ICompanionServiceView, IItem } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';

const manifestDigest = 'a'.repeat(64);
const declaration = {
  alias: 'notes', displayName: 'My notes', manifestDigest,
  tools: [{
    name: 'search', description: 'Search my notes', readOnly: true,
    inputSchema: {
      type: 'object', properties: { query: { type: 'string' } },
      required: ['query'], additionalProperties: false,
    },
  }],
};

async function paired() {
  const s = stage({ locale: 'en' });
  const issued = await s.request<{ code: string }>('POST /companion-pair-code');
  const claimed = await s.request<{ id: string; token: string }>('POST /companion-claim', {
    session: '', body: { code: issued.body.code, name: 'My Mac' },
  });
  expect(claimed.status).toBe(200);
  const token = claimed.body.token;
  const registered = await s.request<{ service: ICompanionServiceView }>('POST /companion-service', {
    session: '', body: { token, ...declaration },
  });
  expect(registered.status).toBe(200);
  return { s, token, companionId: claimed.body.id, service: registered.body.service };
}

describe('paired read services', () => {
  it('requires a paired token and browser grant, then records one exact read after approval', async () => {
    const { s, token, service } = await paired();
    expect(service.state).toBe('discovered');
    expect(service.companionLastSeenAt).toBeDefined();
    expect(service.enabledTools).toEqual([]);
    expect((await s.request('POST /companion-service', {
      session: '', body: { token: 'person-1.invalid', ...declaration },
    })).status).toBe(403);
    expect((await s.request('PATCH /companion-services/' + service.id, {
      session: '', body: { enabledTools: ['search'] },
    })).status).toBe(403);
    expect((await s.request('PATCH /companion-services/' + service.id, {
      body: { enabledTools: ['search'] },
    })).status).toBe(200);

    s.platform.state.script = () => [
      { calls: [{ name: 'companion_notes_0', arguments: { query: 'Friday' } }] },
      { output: 'x'.repeat(20_000) },
    ];
    expect((await s.request('POST /messages', {
      body: { id: 'message-notes', text: '@notes Search Friday', at: new Date(s.world.now).toISOString() },
    })).status).toBe(200);
    await s.calm();
    const run = [...s.platform.runs.values()][0];
    expect(run?.request.tools?.some(({ name }) => name === 'companion_notes_0')).toBe(true);
    expect(run?.request.mcpServers).toBeUndefined();
    const approval = (await s.request<{ items: IItem[] }>('GET /thread')).body.items
      .flatMap((item) => item.cards ?? []).find((card) => card.kind === 'mcp');
    if (!approval || approval.kind !== 'mcp') throw new Error('Approval card is missing');
    expect(approval.approval).toMatchObject({
      service: 'My notes', tool: 'search', arguments: { query: 'Friday' },
      state: 'waiting', method: 'companion',
    });
    expect((await s.request('POST /companion-job-claim', {
      session: '', body: { token },
    })).body).toEqual({ job: null });
    expect((await s.request(`POST /mcp-approvals/${approval.approval.id}`, {
      body: { approve: true },
    })).status).toBe(200);
    await s.calm();
    const claim = await s.request<{ job: {
      id: string; service: string; manifestDigest: string; tool: string;
      arguments: Record<string, unknown>; attemptId: string;
    } | null }>('POST /companion-job-claim', { session: '', body: { token } });
    expect(claim.status).toBe(200);
    expect(claim.body.job).toMatchObject({
      service: 'notes', manifestDigest, tool: 'search', arguments: { query: 'Friday' },
    });
    const job = claim.body.job;
    if (!job) throw new Error('Job is missing');
    expect((await s.request('POST /companion-job-claim', {
      session: '', body: { token },
    })).body).toEqual({ job: null });
    const completed = await s.request(`POST /companion-job-complete/${job.id}`, {
      session: '', body: { token, attemptId: job.attemptId, output: 'Friday: design review' },
    });
    expect(completed.status).toBe(200);
    await s.calm();
    expect(run?.answered[0]?.toolResults[0]).toMatchObject({
      output: 'Source: My notes on the paired computer.\nFriday: design review',
    });
    const reply = (await s.request<{ items: IItem[] }>('GET /thread')).body.items
      .find((item) => item.text.endsWith('Source on your paired computer: My notes'));
    expect(reply).toBeDefined();
    expect(reply?.text.length).toBe(20_000);
    const listed = await s.request<{ services: ICompanionServiceView[] }>('GET /companion-services');
    expect(listed.body.services[0]?.state).toBe('responded');
    expect(JSON.stringify(listed.body)).not.toContain(token);
    expect(JSON.stringify([...s.platform.runs.values()])).not.toContain(token);
    expect((await s.request(`POST /companion-job-complete/${job.id}`, {
      session: '', body: { token, attemptId: job.attemptId, output: 'Friday: design review' },
    })).status).toBe(200);
    expect((await s.request(`POST /companion-job-complete/${job.id}`, {
      session: '', body: { token, attemptId: job.attemptId, output: 'changed reply' },
    })).status).toBe(409);
  });

  it('revokes a queued or claimed job on manifest change and never redelivers it', async () => {
    const { s, token, service } = await paired();
    await s.request(`PATCH /companion-services/${service.id}`, { body: { enabledTools: ['search'] } });
    s.platform.state.script = () => [
      { calls: [{ name: 'companion_notes_0', arguments: { query: 'secret' } }] },
      { output: 'No result was available.' },
    ];
    await s.request('POST /messages', {
      body: { id: 'message-revoked', text: '@notes Search', at: new Date(s.world.now).toISOString() },
    });
    await s.calm();
    const card = (await s.request<{ items: IItem[] }>('GET /thread')).body.items
      .flatMap((item) => item.cards ?? []).find((one) => one.kind === 'mcp');
    if (!card || card.kind !== 'mcp') throw new Error('Approval card is missing');
    await s.request(`POST /mcp-approvals/${card.approval.id}`, { body: { approve: true } });
    await s.calm();
    const first = await s.request<{ job: { id: string; attemptId: string } | null }>(
      'POST /companion-job-claim', { session: '', body: { token } },
    );
    if (!first.body.job) throw new Error('Job is missing');
    s.restart();
    const changed = await s.request('POST /companion-service', {
      session: '', body: { token, ...declaration, manifestDigest: 'b'.repeat(64) },
    });
    expect(changed.status).toBe(200);
    expect((await s.request<{ job: unknown }>('POST /companion-job-claim', {
      session: '', body: { token },
    })).body.job).toBeNull();
    expect((await s.request(`POST /companion-job-complete/${first.body.job.id}`, {
      session: '', body: { token, attemptId: first.body.job.attemptId, output: 'old result' },
    })).status).toBe(409);
    expect((await s.request<{ services: ICompanionServiceView[] }>('GET /companion-services'))
      .body.services[0]?.enabledTools).toEqual([]);
  });

  it('keeps the completed read across a lost platform answer without claiming it again', async () => {
    const { s, token, service } = await paired();
    await s.request(`PATCH /companion-services/${service.id}`, { body: { enabledTools: ['search'] } });
    s.platform.state.script = () => [
      { calls: [{ name: 'companion_notes_0', arguments: { query: 'today' } }] },
      { output: 'One note found.' },
    ];
    await s.request('POST /messages', {
      body: { id: 'message-replay', text: '@notes Find today', at: new Date(s.world.now).toISOString() },
    });
    await s.calm();
    const run = [...s.platform.runs.values()][0];
    const card = (await s.request<{ items: IItem[] }>('GET /thread')).body.items
      .flatMap((item) => item.cards ?? []).find((one) => one.kind === 'mcp');
    if (!card || card.kind !== 'mcp') throw new Error('Approval card is missing');
    await s.request(`POST /mcp-approvals/${card.approval.id}`, { body: { approve: true } });
    await s.calm();
    const claimed = await s.request<{ job: { id: string; attemptId: string } | null }>(
      'POST /companion-job-claim', { session: '', body: { token } },
    );
    if (!claimed.body.job) throw new Error('Job is missing');
    const answer = s.host.platform.answerRun.bind(s.host.platform);
    let lost = false;
    s.host.platform.answerRun = async <TResult>(...args: Parameters<typeof answer>) => {
      const result = await answer<TResult>(...args);
      if (!lost) {
        lost = true;
        throw new PlatformApiError('network', 0, 'The answer receipt was lost');
      }
      return result;
    };
    await s.request(`POST /companion-job-complete/${claimed.body.job.id}`, {
      session: '',
      body: { token, attemptId: claimed.body.job.attemptId, output: 'A note about today' },
    });
    await s.calm();
    s.restart();
    await s.until(s.world.now + 60_000);
    expect(run?.answered).toHaveLength(1);
    expect((await s.request<{ job: unknown }>('POST /companion-job-claim', {
      session: '', body: { token },
    })).body.job).toBeNull();
  });

  it('turns a claimed read with no completion into an unknown receipt', async () => {
    const { s, token, service } = await paired();
    await s.request(`PATCH /companion-services/${service.id}`, { body: { enabledTools: ['search'] } });
    s.platform.state.script = () => [
      { calls: [{ name: 'companion_notes_0', arguments: { query: 'lost' } }] },
      { output: 'The result was not confirmed.' },
    ];
    await s.request('POST /messages', {
      body: { id: 'message-lost', text: '@notes Find lost', at: new Date(s.world.now).toISOString() },
    });
    await s.calm();
    const card = (await s.request<{ items: IItem[] }>('GET /thread')).body.items
      .flatMap((item) => item.cards ?? []).find((one) => one.kind === 'mcp');
    if (!card || card.kind !== 'mcp') throw new Error('Approval card is missing');
    await s.request(`POST /mcp-approvals/${card.approval.id}`, { body: { approve: true } });
    await s.calm();
    const claimed = await s.request<{ job: { id: string; attemptId: string } | null }>(
      'POST /companion-job-claim', { session: '', body: { token } },
    );
    if (!claimed.body.job) throw new Error('Job is missing');
    const run = [...s.platform.runs.values()][0];
    await s.until(s.world.now + 2 * 60_000 + 1);
    expect(s.sql.all('SELECT state FROM companion_jobs')).toMatchObject([{ state: 'unknown' }]);
    expect(run?.answered[0]?.toolResults[0]).toMatchObject({ isError: true });
    expect(outputsOf(run)[0]?.output).toContain('Check the local service before requesting it again');
    expect((await s.request<{ job: unknown }>('POST /companion-job-claim', {
      session: '', body: { token },
    })).body.job).toBeNull();
    expect((await s.request(`POST /companion-job-complete/${claimed.body.job.id}`, {
      session: '', body: { token, attemptId: claimed.body.job.attemptId, output: 'too late' },
    })).status).toBe(409);
  });

  it('declines arguments the local companion would reject before issuing a job', async () => {
    const { s, token, service } = await paired();
    await s.request(`PATCH /companion-services/${service.id}`, { body: { enabledTools: ['search'] } });
    s.platform.state.script = () => [
      { calls: [{ name: 'companion_notes_0', arguments: { query: 'x'.repeat(8_192) } }] },
      { output: 'The read was not run.' },
    ];
    await s.request('POST /messages', {
      body: { id: 'message-large', text: '@notes Find a note', at: new Date(s.world.now).toISOString() },
    });
    await s.calm();
    expect(s.sql.all('SELECT state FROM companion_approvals')).toMatchObject([{ state: 'declined' }]);
    expect(s.sql.all('SELECT id FROM companion_jobs')).toEqual([]);
    expect((await s.request<{ job: unknown }>('POST /companion-job-claim', {
      session: '', body: { token },
    })).body.job).toBeNull();
    expect((await s.request<{ services: ICompanionServiceView[] }>('GET /companion-services'))
      .body.services[0]?.state).toBe('discovered');
  });

  it('withdraws an active approval immediately when its paired computer is revoked', async () => {
    const { s, token, service, companionId } = await paired();
    await s.request(`PATCH /companion-services/${service.id}`, { body: { enabledTools: ['search'] } });
    s.platform.state.script = () => [
      { calls: [{ name: 'companion_notes_0', arguments: { query: 'private' } }] },
      { output: 'No external read happened.' },
    ];
    await s.request('POST /messages', {
      body: { id: 'message-device-revoke', text: '@notes Search private',
        at: new Date(s.world.now).toISOString() },
    });
    await s.calm();
    expect(s.sql.all('SELECT state FROM companion_approvals')).toMatchObject([{ state: 'waiting' }]);
    expect((await s.request(`DELETE /companions/${companionId}`)).status).toBe(200);
    await s.calm();
    expect(s.sql.all('SELECT state FROM companion_approvals')).toMatchObject([{ state: 'declined' }]);
    expect(s.sql.all('SELECT id FROM companion_jobs')).toEqual([]);
    expect(s.sql.all("SELECT state FROM turns WHERE state IN ('ready','sent')")).toEqual([]);
    expect((await s.request<{ services: ICompanionServiceView[] }>('GET /companion-services'))
      .body.services).toEqual([]);
    expect((await s.request('POST /companion-job-claim', {
      session: '', body: { token },
    })).status).toBe(403);
  });
});
