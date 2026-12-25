import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import { createRequire } from 'node:module';
import type { TLSSocket } from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from 'vitest';

let directory: string;
let certificate: string;
let key: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'egress-tls-fixture-'));
  certificate = join(directory, 'certificate.pem');
  key = join(directory, 'fixture-key.pem');
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=pinned-fixture.invalid',
        '-addext',
        'subjectAltName=DNS:pinned-fixture.invalid',
        '-keyout',
        key,
        '-out',
        certificate,
      ],
      { stdio: 'pipe' },
    );
  } catch (error) {
    throw new Error('These tests make their certificate with the openssl command, which failed', {
      cause: error,
    });
  }
});
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture() {
  const requests: { host?: string; servername: string | false | null }[] = [];
  const server: Server = createServer(
    { key: readFileSync(key), cert: readFileSync(certificate) },
    (request, response) => {
      requests.push({
        host: request.headers.host,
        servername: (request.socket as TLSSocket).servername,
      });
      response.end('tls-fixture-canary');
    },
  );
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('TLS fixture listener unavailable');
  return { port: address.port, requests };
}

/** What a process that trusts `trusted`, and nothing else of this machine's, gets for `url`. */
async function client(
  url: string,
  trusted?: string,
): Promise<{ ok: boolean; body?: string; code?: string }> {
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  const entry = new URL('./egress-policy.ts', import.meta.url).href;
  const script = `import { fetchWithEgressPolicy } from ${JSON.stringify(entry)};
  try {
    const url = process.argv[1];
    const result = await fetchWithEgressPolicy(url, {},
      { allowedHosts: [new URL(url).hostname] }, { lookup: async () => ['127.0.0.1'] });
    process.stdout.write(JSON.stringify(result.ok ? { ok: true, body: Buffer.from(result.body).toString() } : { ok: false, code: result.rejection.reason }));
  } catch (error) { process.stdout.write(JSON.stringify({ ok: false, code: error.cause?.code ?? error.code ?? error.name })); }`;
  // The disposable certificate is trusted only in this fixture child. Parent/user trust settings stay untouched.
  const request = promisify(execFile)(
    process.execPath,
    ['--import', tsx, '--conditions=source', '--input-type=module', '-e', script, url],
    { env: trusted ? { NODE_EXTRA_CA_CERTS: trusted } : {} },
  );
  onTestFinished(() => void request.child.kill('SIGKILL'));
  return JSON.parse((await request).stdout) as { ok: boolean; body?: string; code?: string };
}

describe('actual pinned HTTPS identity and certificate validation', () => {
  it('keeps URL Host/SNI and validates the certificate against that hostname while connecting to the pinned IP', async () => {
    const f = await fixture();
    expect(await client(`https://pinned-fixture.invalid:${f.port}/`, certificate)).toEqual({
      ok: true,
      body: 'tls-fixture-canary',
    });
    expect(f.requests).toEqual([
      { host: `pinned-fixture.invalid:${f.port}`, servername: 'pinned-fixture.invalid' },
    ]);
  });

  it('refuses a trusted certificate for the wrong original hostname before an HTTP request is sent', async () => {
    const f = await fixture();
    expect(await client(`https://wrong-fixture.invalid:${f.port}/`, certificate)).toEqual({
      ok: false,
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
    expect(f.requests).toHaveLength(0);
  });

  it('does not disable certificate verification to make a pinned connection work', async () => {
    const f = await fixture();
    expect(await client(`https://pinned-fixture.invalid:${f.port}/`)).toEqual({
      ok: false,
      code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
    });
    expect(f.requests).toHaveLength(0);
  });
});
