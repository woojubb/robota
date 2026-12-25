import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it, vi } from 'vitest';

import { deskCompanionDirectory } from '../../../packages/agent-cli/src/desk/desk-pair-command.js';
import { runDeskServeCommand } from '../../../packages/agent-cli/src/desk/desk-serve-command.js';
import { readDeskManifest } from '../../../packages/agent-cli/src/desk/desk-serve-manifest.js';
import type { ICliRuntimeContext } from '../../../packages/agent-cli/src/product/runtime-context.js';

import type { IItem } from '../../../apps/assistant/src/shared/contract';
import { stage } from '../../../apps/assistant/src/server/__tests__/stage';
import { HANG_BOUND_MS } from '../../../vitest.hang-bound';

const fixture = fileURLToPath(new URL('../../../packages/agent-cli/src/desk/__tests__/fixtures/desk-read-stdio.mjs', import.meta.url));

/** Limits that come after the case's own, which began earlier: a server that never answers is left to that one. */
const HANG_BOUND_LIMITS = {
  startupMs: HANG_BOUND_MS, requestMs: HANG_BOUND_MS, callMs: HANG_BOUND_MS, cleanupMs: HANG_BOUND_MS,
};

it('reads through a real local stdio MCP process and the person-owned job API', async () => {
  const home = mkdtempSync(join(tmpdir(), 'desk-local-read-'));
  const previous = process.env.DESK_FIXTURE_MARKER;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-19T00:41:00Z'));
  try {
    const s = stage({ locale: 'en' });
    const runtime = {
      layout: { userRoot: join(home, 'state') },
      config: { identity: { cliName: 'test-product' } },
    } as ICliRuntimeContext;
    const local = deskCompanionDirectory(runtime.layout.userRoot);
    const marker = join(home, 'calls.txt');
    process.env.DESK_FIXTURE_MARKER = marker;
    const code = (await s.request<{ code: string }>('POST /companion-pair-code')).body.code;
    const pairing = await s.request<{ id: string; token: string }>('POST /companion-claim', {
      session: '', body: { code, name: 'Test computer' },
    });
    expect(pairing.status).toBe(200);
    writeFileSync(join(local, 'pairing.json'), JSON.stringify({
      origin: 'https://desk.test', id: pairing.body.id, token: pairing.body.token,
    }), { flag: 'wx', mode: 0o600 });
    writeFileSync(join(local, 'manifest.json'), JSON.stringify({ version: 1, services: [{
      alias: 'notes', displayName: 'Local notes', command: process.execPath,
      args: [fixture], root: dirname(fixture), cwd: dirname(fixture),
      environment: ['DESK_FIXTURE_MARKER'], readOnlyTools: ['read_note'],
    }] }), { flag: 'wx', mode: 0o600 });
    const digest = readDeskManifest(runtime.layout.userRoot).services[0]?.manifestDigest;
    const routes: Record<string, string> = {
      '/api/companion/services': 'POST /companion-service',
      '/api/companion/jobs/claim': 'POST /companion-job-claim',
    };
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const route = routes[path] ?? (path.startsWith('/api/companion/jobs/') && path.endsWith('/complete')
        ? `POST /companion-job-complete/${path.split('/')[4]}` : undefined);
      if (!route) throw new Error('Unexpected companion route');
      const token = /^Bearer (\S+)$/u.exec(new Headers(init?.headers).get('authorization') ?? '')?.[1];
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const answer = await s.request(route, { body: { ...body, token }, session: '' });
      return new Response(JSON.stringify(answer.body), {
        status: answer.status, headers: { 'content-type': 'application/json' },
      });
    }) as typeof globalThis.fetch;
    const serve = () => runDeskServeCommand(['--once'], runtime, {
      fetchImpl, stdout: () => undefined, stderr: () => undefined, limits: HANG_BOUND_LIMITS,
    });

    expect(await serve()).toBe(0);
    const catalog = await s.request<{ services: { id: string; manifestDigest: string }[] }>(
      'GET /companion-services',
    );
    expect(catalog.body.services).toMatchObject([{ manifestDigest: digest }]);
    const serviceId = catalog.body.services[0]?.id ?? '';
    expect((await s.request(`PATCH /companion-services/${serviceId}`, {
      body: { enabledTools: ['read_note'] },
    })).status).toBe(200);
    s.platform.state.script = () => [
      { calls: [{ name: 'companion_notes_0', arguments: { topic: 'tea' } }] },
      { output: 'The note says tea.' },
    ];
    await s.request('POST /messages', {
      body: { id: 'message-stdio', text: '@notes Read the tea note', at: new Date(s.world.now).toISOString() },
    });
    await s.calm();
    const card = (await s.request<{ items: IItem[] }>('GET /thread')).body.items
      .flatMap((item) => item.cards ?? []).find((one) => one.kind === 'mcp');
    if (!card || card.kind !== 'mcp') throw new Error('Approval card is missing');
    expect((await s.request(`POST /mcp-approvals/${card.approval.id}`, {
      body: { approve: true },
    })).status).toBe(200);
    await s.calm();
    expect(await serve()).toBe(0);
    await s.calm();
    expect(readFileSync(marker, 'utf8')).toBe('read_note\n');
    expect((await s.request<{ items: IItem[] }>('GET /thread')).body.items
      .some((item) => item.text.includes('Source on your paired computer: Local notes'))).toBe(true);
    expect((await s.request<{ services: { state: string }[] }>('GET /companion-services'))
      .body.services[0]?.state).toBe('responded');
    expect(await serve()).toBe(0);
    expect(readFileSync(marker, 'utf8')).toBe('read_note\n');
  } finally {
    if (previous === undefined) delete process.env.DESK_FIXTURE_MARKER;
    else process.env.DESK_FIXTURE_MARKER = previous;
    vi.useRealTimers();
    rmSync(home, { recursive: true, force: true });
  }
});
