import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { readDeskPairing, runDeskForgetCommand, runDeskPairCommand } from '../desk-pair-command.js';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

function context() {
  const home = mkdtempSync(join(tmpdir(), 'desk-pair-'));
  roots.push(home);
  const runtime = createTestProductRuntime('test-product', { HOME: home });
  const code = `person_1.${'a'.repeat(43)}`;
  const token = `person_1.${'b'.repeat(43)}`;
  let out = '';
  let err = '';
  const calls: { path: string; headers: Headers; body: string }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const headers = new Headers(init?.headers);
    const body = String(init?.body ?? '');
    calls.push({ path, headers, body });
    if (path === '/api/companion/claim')
      return new Response(JSON.stringify({ id: 'device-1', token }), { status: 200 });
    return new Response(JSON.stringify({ paired: true }), { status: 200 });
  }) as typeof globalThis.fetch;
  return {
    runtime, code, token, calls,
    deps: {
      fetchImpl,
      prompt: async () => code,
      stdout: (text: string) => { out += text; },
      stderr: (text: string) => { err += text; },
    },
    output: () => ({ out, err }),
  };
}

it('pairs with a one-use code, verifies, and stores a private local credential', async () => {
  const c = context();
  expect(await runDeskPairCommand([], c.runtime, c.deps)).toBe(0);
  expect(c.calls.map(({ path }) => path)).toEqual([
    '/api/companion/claim', '/api/companion/verify',
  ]);
  expect(JSON.parse(c.calls[0]!.body)).toEqual({ code: c.code, name: 'Local companion' });
  expect(c.calls[1]!.headers.get('authorization')).toBe(`Bearer ${c.token}`);
  expect(readDeskPairing(c.runtime)).toEqual({
    origin: 'https://desk.robota.io', id: 'device-1', token: c.token,
  });
  const file = join(c.runtime.layout.userRoot, 'desk-companion', 'pairing.json');
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(c.output().out).toContain('No external service is connected yet');
  expect(JSON.stringify(c.output())).not.toContain(c.code);
  expect(JSON.stringify(c.output())).not.toContain(c.token);
  expect(c.runtime.layout.credentialPaths).toContain(join(c.runtime.layout.userRoot, 'desk-companion'));
  expect(await runDeskPairCommand([], c.runtime, c.deps)).toBe(1);
  expect(c.calls).toHaveLength(2);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  expect(runDeskForgetCommand([], c.runtime)).toBe(0);
  expect(readDeskPairing(c.runtime)).toBeUndefined();
});

it('refuses unsafe destinations and never prints a failed claim credential', async () => {
  const c = context();
  expect(await runDeskPairCommand(['--url', 'http://example.com'], c.runtime, c.deps)).toBe(1);
  expect(c.calls).toEqual([]);
  const badFetch = (async () => new Response(JSON.stringify({ token: c.token }), { status: 403 })) as typeof globalThis.fetch;
  expect(await runDeskPairCommand([], c.runtime, { ...c.deps, fetchImpl: badFetch })).toBe(1);
  expect(readDeskPairing(c.runtime)).toBeUndefined();
  expect(JSON.stringify(c.output())).not.toContain(c.token);
  expect(JSON.stringify(c.output())).not.toContain(c.code);
  expect(existsSync(join(c.runtime.layout.userRoot, 'desk-companion', 'pairing.json'))).toBe(false);
});
