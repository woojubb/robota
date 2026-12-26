import { createBuiltInBinaryEnvironment, createBuiltInBinaryRuntime } from '../helpers/product-runtime.js';
import { endSourceRuns, spawnSourceRun, type ISourceRun } from '../helpers/source-run.js';
import { NO_REQUEST_TIMEOUT } from '../helpers/start-deadline.js';
import { makeCanonicalTempDir } from '../helpers/temporary-directory.js';
import { removeTestHome, startTestHomeBroker } from '../helpers/test-home.js';
import { spawnSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';

const PRODUCT_BIN = fileURLToPath(new URL('../../../bin/agent.cjs', import.meta.url));
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cross-fidelity.jsonl');

// Here rather than in each case: a case whose awaited line never comes is still waiting when the test
// limit ends it, and nothing after that wait runs.
const scratch: { cwd: string; home: string }[] = [];
afterEach(async () => {
  await endSourceRuns();
  for (const { cwd, home } of scratch.splice(0)) {
    rmSync(cwd, { recursive: true, force: true });
    await removeTestHome(home, createBuiltInBinaryRuntime(home));
  }
});

/** The loopback server, which writes its token file and says where it listens. */
function serveLoopback(cwd: string, home: string, tokenFile: string): ISourceRun {
  return spawnSourceRun(
    process.execPath,
    [
      PRODUCT_BIN,
      'mcp',
      'serve',
      '--http-token-file',
      tokenFile,
      '--allowed-tools',
      'Read',
      '--session-log',
      FIXTURE,
      '--no-session-persistence',
    ],
    { cwd, env: createBuiltInBinaryEnvironment(home) },
  );
}

/** A client attached to the loopback server with the token the server wrote. */
async function attach(run: ISourceRun, tokenFile: string): Promise<{ client: Client; url: string }> {
  await run.said(/MCP HTTP listening at http:\/\/127\.0\.0\.1:\d+\/mcp/);
  const url = run.stderr().match(/http:\/\/127\.0\.0\.1:\d+\/mcp/)?.[0];
  if (!url) throw new Error('MCP HTTP endpoint missing');
  const token = readFileSync(tokenFile, 'utf8').trim();
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  expect(run.stderr()).not.toContain(token);
  const client = new Client({ name: 'http-binary-test', version: '1' });
  onTestFinished(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
    NO_REQUEST_TIMEOUT,
  );
  return { client, url };
}

describe('built-in mcp serve loopback HTTP binary', () => {
  it('issues a token and serves a real client that shows it', async () => {
    const { cwd, home } = await prepareHome('test-product-mcp-http');
    const tokenFile = join(home, 'mcp-token');
    writeFileSync(join(cwd, 'message.txt'), 'MCP_HTTP_OK');
    const run = serveLoopback(cwd, home, tokenFile);
    let stdout = '';
    run.child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    const { client, url } = await attach(run, tokenFile);
    expect(stdout).toBe('');
    const tools = (await client.listTools(undefined, NO_REQUEST_TIMEOUT)).tools;
    expect(tools.map((tool) => tool.name)).toContain('robota_submit');
    expect(tools.find((tool) => tool.name === 'robota_submit')?.description).toBe(
      'Submit a prompt to the agent and await its own turn',
    );
    const result = await client.callTool({
      name: 'Read',
      arguments: { filePath: join(cwd, 'message.txt') },
    }, NO_REQUEST_TIMEOUT);
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).toContain('MCP_HTTP_OK');
    expect((await fetch(url, { method: 'POST' })).status).toBe(401);
  });

  // Windows has no mode bits, and a signal ends the process there without running a handler.
  it.skipIf(process.platform === 'win32')(
    'keeps the token to its owner, and on SIGTERM ends with a client attached and removes it',
    async () => {
      const { cwd, home } = await prepareHome('test-product-mcp-http-end');
      const tokenFile = join(home, 'mcp-token');
      const run = serveLoopback(cwd, home, tokenFile);
      const { client } = await attach(run, tokenFile);
      await client.listTools(undefined, NO_REQUEST_TIMEOUT);
      expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
      run.child.kill('SIGTERM');
      expect((await run.ended).status).toBe(0);
      expect(existsSync(tokenFile)).toBe(false);
    },
  );
});

async function prepareHome(prefix: string): Promise<{ cwd: string; home: string }> {
  const cwd = makeCanonicalTempDir(`${prefix}-cwd-`);
  const home = makeCanonicalTempDir(`${prefix}-home-`);
  mkdirSync(join(home, '.robota'));
  writeFileSync(
    join(home, '.robota', 'settings.json'),
    JSON.stringify({
      currentProvider: 'anthropic',
      providers: {
        anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'mcp-dummy-key' },
      },
    }),
  );
  scratch.push({ cwd, home });
  await startTestHomeBroker(home, createBuiltInBinaryRuntime(home));
  return { cwd, home };
}

function get(
  port: number,
  path: string,
  method: string,
): Promise<{ status: number; challenge: string | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: { Host: 'agents.example.test', 'Content-Type': 'application/json' },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            challenge: res.headers['www-authenticate'],
            body,
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(method === 'POST' ? '{}' : undefined);
  });
}

/** The server that authorizes remote clients, and the port it bound. */
async function serveRemote(cwd: string, home: string): Promise<{ port: number; run: ISourceRun }> {
  const run = spawnSourceRun(
    process.execPath,
    [
      PRODUCT_BIN,
      'mcp',
      'serve',
      '--http-public-url',
      'https://agents.example.test/test-product/mcp',
      '--oauth-issuer',
      'https://auth.example.test',
      '--oauth-scopes',
      'mcp:use',
      '--oauth-allowed-subjects',
      'alice',
      '--allowed-tools',
      'Read',
      '--session-log',
      FIXTURE,
      '--no-session-persistence',
    ],
    { cwd, env: createBuiltInBinaryEnvironment(home) },
  );
  await run.said(/MCP HTTP listening on 127\.0\.0\.1:\d+ for https:/);
  return { port: Number(run.stderr().match(/127\.0\.0\.1:(\d+)/)?.[1]), run };
}

describe('built-in mcp serve remote authorization binary', () => {
  it('refuses a non-loopback bind with the loopback token file', async () => {
    const { cwd, home } = await prepareHome('test-product-mcp-refuse');
    const tokenFile = join(home, 'mcp-token');
    const result = spawnSync(
      process.execPath,
      [PRODUCT_BIN, 'mcp', 'serve', '--http-host', '0.0.0.0', '--http-token-file', tokenFile],
      { cwd, env: createBuiltInBinaryEnvironment(home), encoding: 'utf8' },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('non-loopback address only with --http-public-url');
    expect(existsSync(tokenFile)).toBe(false);
  });

  it('serves protected-resource metadata and challenges a request without a token', async () => {
    const { cwd, home } = await prepareHome('test-product-mcp-remote');
    const { port, run } = await serveRemote(cwd, home);
    const metadata = await get(port, '/.well-known/oauth-protected-resource/test-product/mcp', 'GET');
    expect(metadata.status).toBe(200);
    expect(JSON.parse(metadata.body)).toMatchObject({
      resource: 'https://agents.example.test/test-product/mcp',
      authorization_servers: ['https://auth.example.test'],
      scopes_supported: ['mcp:use'],
    });
    const refused = await get(port, '/test-product/mcp', 'POST');
    expect(refused.status).toBe(401);
    expect(refused.body).toBe('');
    expect(refused.challenge).toBe(
      'Bearer resource_metadata="https://agents.example.test/.well-known/oauth-protected-resource/test-product/mcp"',
    );
    await run.said(/MCP HTTP refused: missing-token \(loopback\)/);
  });

  // Windows delivers no SIGTERM: the process ends there without running a handler.
  it.skipIf(process.platform === 'win32')('ends on SIGTERM after it has answered', async () => {
    const { cwd, home } = await prepareHome('test-product-mcp-remote-end');
    const { port, run } = await serveRemote(cwd, home);
    expect((await get(port, '/test-product/mcp', 'POST')).status).toBe(401);
    run.child.kill('SIGTERM');
    expect((await run.ended).status).toBe(0);
  });
});
