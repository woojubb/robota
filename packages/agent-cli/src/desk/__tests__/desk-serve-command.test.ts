import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LONGEST_TIMER_MS } from '@robota-sdk/agent-core';
import { afterEach, expect, it } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { deskCompanionDirectory } from '../desk-pair-command.js';
import { runDeskServeCommand } from '../desk-serve-command.js';
import {
  acknowledgeDeskResult, deskPairingIdentity, readDeskJob, recordDeskClaim, recordDeskResult,
} from '../desk-serve-journal.js';
import { readDeskManifest } from '../desk-serve-manifest.js';
import { callDeskLocalRead, discoverDeskLocalTools, selectDeskReadTools } from '../desk-serve-mcp.js';

const fixture = fileURLToPath(new URL('./fixtures/desk-read-stdio.mjs', import.meta.url));
const previousMarker = process.env.DESK_FIXTURE_MARKER;
const previousLargeCatalog = process.env.DESK_FIXTURE_LARGE_CATALOG;
const roots: string[] = [];
// A session can take the longest timer even though the stdio authority caps cleanup at two minutes.
const limits = {
  startupMs: LONGEST_TIMER_MS, requestMs: LONGEST_TIMER_MS, callMs: LONGEST_TIMER_MS, cleanupMs: 120_000,
};
/** A job that no run is slow enough to outlive. */
const NEVER_EXPIRES = '9999-01-01T00:00:00.000Z';

afterEach(() => {
  if (previousMarker === undefined) delete process.env.DESK_FIXTURE_MARKER;
  else process.env.DESK_FIXTURE_MARKER = previousMarker;
  if (previousLargeCatalog === undefined) delete process.env.DESK_FIXTURE_LARGE_CATALOG;
  else process.env.DESK_FIXTURE_LARGE_CATALOG = previousLargeCatalog;
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'desk-serve-'));
  roots.push(home);
  const runtime = createTestProductRuntime('test-product', { HOME: home });
  const userRoot = runtime.layout.userRoot;
  const local = deskCompanionDirectory(userRoot);
  const token = `person_1.${'b'.repeat(43)}`;
  writeFileSync(join(local, 'pairing.json'), JSON.stringify({
    origin: 'https://desk.robota.io', id: 'device-1', token,
  }), { flag: 'wx', mode: 0o600 });
  const marker = join(home, 'calls.txt');
  process.env.DESK_FIXTURE_MARKER = marker;
  writeFileSync(join(local, 'manifest.json'), JSON.stringify({ version: 1, services: [{
    alias: 'notes', displayName: 'Local notes', command: process.execPath,
    args: [fixture], root: dirname(fixture), cwd: dirname(fixture),
    environment: ['DESK_FIXTURE_MARKER'], readOnlyTools: ['read_note'],
  }] }), { flag: 'wx', mode: 0o600 });
  const pairingIdentity = deskPairingIdentity({ origin: 'https://desk.robota.io', id: 'device-1', token });
  return { home, runtime, userRoot, local, marker, token, pairingIdentity,
    service: readDeskManifest(userRoot).services[0]! };
}

it('a local manifest cannot grant the model an app-only read, even on rediscovery', () => {
  const { service } = setup();
  const select = (visibility: ('app' | 'model')[]) => selectDeskReadTools(service, {
    identity: { serverId: 'notes', serverName: 'notes', serverVersion: '1', protocolVersion: '2025-06-18' },
    tools: {
      state: { kind: 'supported', count: 1, listChanged: true }, pages: 1,
      items: [{
        name: 'read_note', inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true }, ui: { visibility },
      }],
    },
    prompts: { state: { kind: 'unsupported' }, items: [], pages: 0 },
    resources: { state: { kind: 'unsupported' }, items: [], pages: 0 },
  });
  expect(select(['model'])).toMatchObject([{ name: 'read_note' }]);
  expect(() => select(['app'])).toThrow(/unavailable/);
});

it('discovers a real stdio MCP read tool and refuses tools outside the local manifest', async () => {
  const c = setup();
  const tools = await discoverDeskLocalTools(c.service, c.userRoot, limits);
  expect(tools).toEqual([expect.objectContaining({ name: 'read_note', readOnly: true })]);
  const read = await callDeskLocalRead(c.service, c.userRoot, 'read_note', { topic: 'tea' }, limits);
  expect(read).toEqual({ output: 'note:tea', isError: false });
  expect(readFileSync(c.marker, 'utf8')).toBe('read_note\n');
  const denied = await callDeskLocalRead(c.service, c.userRoot, 'write_note', {}, limits);
  expect(denied.isError).toBe(true);
  expect(readFileSync(c.marker, 'utf8')).toBe('read_note\n');
  const injected = `$(touch ${join(c.home, 'unexpected')})`;
  const literal = await callDeskLocalRead(c.service, c.userRoot, 'read_note', { topic: injected }, limits);
  expect(literal).toEqual({ output: `note:${injected}`, isError: false });
  expect(existsSync(join(c.home, 'unexpected'))).toBe(false);
});

it('registers only public catalog fields and does not re-execute after a lost completion reply', async () => {
  const c = setup();
  const job = {
    id: 'job-1', attemptId: 'attempt-1', service: 'notes',
    manifestDigest: c.service.manifestDigest, tool: 'read_note',
    arguments: { topic: 'tea' }, expiresAt: NEVER_EXPIRES,
  };
  const requests: { path: string; body: Record<string, unknown>; authorization: string | null }[] = [];
  let lost = true;
  let firstClaim = true;
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({ path, body, authorization: new Headers(init?.headers).get('authorization') });
    if (path === '/api/companion/services')
      return new Response(JSON.stringify({ service: {
        alias: body['alias'], manifestDigest: body['manifestDigest'],
      } }), { status: 200 });
    if (path === '/api/companion/jobs/claim') {
      const result = firstClaim ? job : null;
      firstClaim = false;
      return new Response(JSON.stringify({ job: result }), { status: 200 });
    }
    if (path === '/api/companion/jobs/job-1/complete' && lost) {
      lost = false;
      throw new Error('lost after server accepted');
    }
    return new Response(JSON.stringify({ accepted: true }), { status: 200 });
  }) as typeof globalThis.fetch;
  let err = '';
  const deps = { limits, fetchImpl, stderr: (text: string) => { err += text; }, stdout: () => undefined };
  expect(await runDeskServeCommand(['--once'], c.runtime, deps)).toBe(1);
  expect(readDeskJob(c.userRoot, job.id)).toMatchObject({ state: 'result', output: 'note:tea' });
  expect(readFileSync(c.marker, 'utf8')).toBe('read_note\n');
  expect(await runDeskServeCommand(['--once'], c.runtime, deps)).toBe(0);
  expect(readDeskJob(c.userRoot, job.id)).toMatchObject({ state: 'acknowledged' });
  expect(readFileSync(c.marker, 'utf8')).toBe('read_note\n');
  const catalog = requests.find(({ path }) => path === '/api/companion/services')!.body;
  expect(catalog).toMatchObject({ alias: 'notes', manifestDigest: c.service.manifestDigest });
  expect(catalog['tools']).toEqual([expect.objectContaining({ name: 'read_note', readOnly: true })]);
  expect(JSON.stringify(catalog)).not.toContain(fixture);
  expect(JSON.stringify(requests)).not.toContain(c.marker);
  expect(requests.every(({ authorization }) => authorization === `Bearer ${c.token}`)).toBe(true);
  expect(err).not.toContain(c.token);
});

it('completes a changed or unauthorized job with a refusal and never runs the child tool', async () => {
  const c = setup();
  let completion: Record<string, unknown> | undefined;
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (path === '/api/companion/services')
      return new Response(JSON.stringify({ service: {
        alias: body['alias'], manifestDigest: body['manifestDigest'],
      } }), { status: 200 });
    if (path === '/api/companion/jobs/claim')
      return new Response(JSON.stringify({ job: {
        id: 'job-2', attemptId: 'attempt-2', service: 'notes',
        manifestDigest: c.service.manifestDigest, tool: 'write_note',
        arguments: {}, expiresAt: NEVER_EXPIRES,
      } }), { status: 200 });
    completion = body;
    return new Response(JSON.stringify({ accepted: true }), { status: 200 });
  }) as typeof globalThis.fetch;
  expect(await runDeskServeCommand(['--once'], c.runtime, {
    limits, fetchImpl, stdout: () => undefined, stderr: () => undefined,
  })).toBe(0);
  expect(completion).toMatchObject({ isError: true });
  expect(existsSync(c.marker)).toBe(false);
});

it('stops when Desk revokes the paired computer without printing its bearer', async () => {
  const c = setup();
  let error = '';
  const fetchImpl = (async () => new Response('{}', { status: 401 })) as typeof globalThis.fetch;
  expect(await runDeskServeCommand(['--once'], c.runtime, {
    limits, fetchImpl, stderr: (text) => { error += text; }, stdout: () => undefined,
  })).toBe(1);
  expect(error).toContain('Desk companion stopped');
  expect(error).not.toContain(c.token);
  expect(existsSync(c.marker)).toBe(false);
});

it('keeps a durable one-shot local receipt after acknowledgement', () => {
  const c = setup();
  const claim = { id: 'job-3', attemptId: 'attempt-3', manifestDigest: c.service.manifestDigest,
    pairingIdentity: c.pairingIdentity };
  expect(recordDeskClaim(c.userRoot, claim)).toBe(true);
  expect(recordDeskClaim(c.userRoot, claim)).toBe(false);
  recordDeskResult(c.userRoot, claim, { output: 'read', isError: false });
  expect(() => recordDeskResult(c.userRoot, claim, { output: 'changed', isError: false })).toThrow();
  acknowledgeDeskResult(c.userRoot, claim);
  expect(recordDeskClaim(c.userRoot, claim)).toBe(false);
  expect(readDeskJob(c.userRoot, claim.id)).toMatchObject({ state: 'acknowledged' });
  const path = join(c.local, 'jobs', `${claim.id}.json`);
  if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
});

it.each([401, 403, 404, 409])('retires a definitively rejected completion (%i) and serves new jobs', async (status) => {
  const c = setup();
  const claim = { id: `old-${status}`, attemptId: 'attempt-old',
    manifestDigest: c.service.manifestDigest, pairingIdentity: c.pairingIdentity };
  recordDeskClaim(c.userRoot, claim);
  recordDeskResult(c.userRoot, claim, { output: 'private old result', isError: false });
  let completions = 0;
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (path.endsWith('/complete')) {
      completions += 1;
      return new Response('{}', { status });
    }
    if (path === '/api/companion/services')
      return new Response(JSON.stringify({ service: {
        alias: body['alias'], manifestDigest: body['manifestDigest'],
      } }), { status: 200 });
    return new Response('{"job":null}', { status: 200 });
  }) as typeof globalThis.fetch;
  const deps = { limits, fetchImpl, stdout: () => undefined, stderr: () => undefined };
  expect(await runDeskServeCommand(['--once'], c.runtime, deps)).toBe(0);
  expect(readDeskJob(c.userRoot, claim.id)).toMatchObject({ state: 'retired' });
  expect(readDeskJob(c.userRoot, claim.id)).not.toHaveProperty('output');
  expect(await runDeskServeCommand(['--once'], c.runtime, deps)).toBe(0);
  expect(completions).toBe(1);
});

it('quarantines an old pairing result locally before using a replacement pairing', async () => {
  const c = setup();
  const claim = { id: 'old-pair', attemptId: 'attempt-old',
    manifestDigest: c.service.manifestDigest, pairingIdentity: c.pairingIdentity };
  recordDeskClaim(c.userRoot, claim);
  recordDeskResult(c.userRoot, claim, { output: 'old account data', isError: false });
  const token = `person_2.${'c'.repeat(43)}`;
  writeFileSync(join(c.local, 'pairing.json'), JSON.stringify({
    origin: 'https://desk.robota.io', id: 'device-2', token,
  }), { mode: 0o600 });
  const paths: string[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    paths.push(path);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (path === '/api/companion/services')
      return new Response(JSON.stringify({ service: {
        alias: body['alias'], manifestDigest: body['manifestDigest'],
      } }), { status: 200 });
    return new Response('{"job":null}', { status: 200 });
  }) as typeof globalThis.fetch;
  expect(await runDeskServeCommand(['--once'], c.runtime, {
    limits, fetchImpl, stdout: () => undefined, stderr: () => undefined,
  })).toBe(0);
  expect(paths).not.toContain('/api/companion/jobs/old-pair/complete');
  expect(paths).toContain('/api/companion/jobs/claim');
  expect(readDeskJob(c.userRoot, claim.id)).toMatchObject({ state: 'retired' });
  expect(readDeskJob(c.userRoot, claim.id)).not.toHaveProperty('output');
});

it('accepts the exact 8192-byte server argument bound and rejects the next byte', async () => {
  const c = setup();
  const overhead = Buffer.byteLength(JSON.stringify({ payload: '' }), 'utf8');
  const args = { payload: 'x'.repeat(8192 - overhead) };
  expect(Buffer.byteLength(JSON.stringify(args), 'utf8')).toBe(8192);
  let job: Record<string, unknown> = {
    id: 'boundary-job', attemptId: 'boundary-attempt', service: 'notes',
    manifestDigest: c.service.manifestDigest, tool: 'read_note', arguments: args,
    expiresAt: NEVER_EXPIRES,
  };
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (path === '/api/companion/services')
      return new Response(JSON.stringify({ service: {
        alias: body['alias'], manifestDigest: body['manifestDigest'],
      } }), { status: 200 });
    if (path === '/api/companion/jobs/claim')
      return new Response(JSON.stringify({ job }), { status: 200 });
    return new Response('{"accepted":true}', { status: 200 });
  }) as typeof globalThis.fetch;
  const deps = { limits, fetchImpl, stdout: () => undefined, stderr: () => undefined };
  expect(await runDeskServeCommand(['--once'], c.runtime, deps)).toBe(0);
  expect(readFileSync(c.marker, 'utf8')).toBe('read_note\n');
  job = { ...job, id: 'over-bound', arguments: { payload: 'x'.repeat(8193 - overhead) } };
  expect(await runDeskServeCommand(['--once'], c.runtime, deps)).toBe(1);
  expect(readFileSync(c.marker, 'utf8')).toBe('read_note\n');
});

it('refuses an oversized local catalog before sending any command metadata to Desk', async () => {
  const c = setup();
  process.env.DESK_FIXTURE_LARGE_CATALOG = '1';
  writeFileSync(join(c.local, 'manifest.json'), JSON.stringify({ version: 1, services: [{
    alias: 'notes', displayName: 'Local notes', command: process.execPath,
    args: [fixture], root: dirname(fixture), cwd: dirname(fixture),
    environment: ['DESK_FIXTURE_MARKER', 'DESK_FIXTURE_LARGE_CATALOG'],
    readOnlyTools: Array.from({ length: 16 }, (_, index) => `read_${index}`),
  }] }), { mode: 0o600 });
  let sent = 0;
  let error = '';
  expect(await runDeskServeCommand(['--once'], c.runtime, {
    limits, fetchImpl: (async () => { sent += 1; throw new Error('must not send'); }) as typeof globalThis.fetch,
    stdout: () => undefined, stderr: (text) => { error += text; },
  })).toBe(1);
  expect(sent).toBe(0);
  expect(error).toContain('catalog is too large');
  expect(error).not.toContain(c.token);
});

it('shows an owner-side manifest example without contacting Desk or revealing the pair token', async () => {
  const c = setup();
  let output = '';
  expect(await runDeskServeCommand(['--example'], c.runtime, {
    fetchImpl: (async () => { throw new Error('must not fetch'); }) as typeof globalThis.fetch,
    stdout: (text) => { output += text; },
  })).toBe(0);
  expect(output).toContain(join(c.local, 'manifest.json'));
  expect(output).toContain('readOnlyTools');
  expect(output).not.toContain(c.token);
});

it('rejects a public local execution manifest', () => {
  const c = setup();
  const path = join(c.local, 'manifest.json');
  // S-1-1-0 is everyone, whatever the language of the machine calls them.
  if (process.platform === 'win32') execFileSync('icacls', [path, '/grant', '*S-1-1-0:R']);
  else chmodSync(path, 0o644);
  expect(() => readDeskManifest(c.userRoot)).toThrow(/private/);
});
