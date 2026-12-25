import { createBuiltInBinaryEnvironment } from '../helpers/product-runtime.js';
import { endSourceRuns, spawnSourceRun, type ISourceRun } from '../helpers/source-run.js';
import { NO_REQUEST_TIMEOUT } from '../helpers/start-deadline.js';
import { spawnSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';

const PRODUCT_BIN = fileURLToPath(new URL('../../../bin/agent.cjs', import.meta.url));
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cross-fidelity.jsonl');

// Here rather than in each case: a case whose awaited line never comes is still waiting when the test
// limit ends it, and nothing after that wait runs.
const scratch: string[] = [];
afterEach(async () => {
  await endSourceRuns();
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Resolves once the server's diagnostics match; rejects when it ends first. */
function diagnosed(run: ISourceRun, pattern: RegExp): Promise<void> {
  return run.whileRunning(
    new Promise((resolve) => {
      const look = (): void => {
        if (!pattern.test(run.stderr())) return;
        run.child.stderr.off('data', look);
        resolve();
      };
      run.child.stderr.on('data', look);
      look();
    }),
  );
}

describe('built-in mcp serve loopback HTTP binary', () => {
  it('issues a private token, serves a real client, and cleans up on SIGTERM', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'test-product-mcp-http-cwd-'));
    const home = mkdtempSync(join(tmpdir(), 'test-product-mcp-http-home-'));
    scratch.push(cwd, home);
    const tokenFile = join(home, 'mcp-token');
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
    writeFileSync(join(cwd, 'message.txt'), 'MCP_HTTP_OK');
    const run = spawnSourceRun(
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
    let stdout = '';
    run.child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    const client = new Client({ name: 'http-binary-test', version: '1' });
    try {
      await diagnosed(run, /MCP HTTP listening at http:\/\/127\.0\.0\.1:\d+\/mcp/);
      // Opened once (which fails if the file is missing): the mode checked is the file read.
      // 0o600 is a no-op without O_CREAT; it states an owner-only mode for static analysis.
      const tokenFd = openSync(tokenFile, 'r', 0o600);
      let token: string;
      try {
        expect(fstatSync(tokenFd).mode & 0o777).toBe(0o600);
        token = readFileSync(tokenFd, 'utf8').trim();
      } finally {
        closeSync(tokenFd);
      }
      expect(token).toMatch(/^[a-f0-9]{64}$/);
      expect(run.stderr()).not.toContain(token);
      expect(stdout).toBe('');
      const url = run.stderr().match(/http:\/\/127\.0\.0\.1:\d+\/mcp/)?.[0];
      if (!url) throw new Error('MCP HTTP endpoint missing');
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }),
        NO_REQUEST_TIMEOUT,
      );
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
    } finally {
      try {
        await client.close();
      } finally {
        run.child.kill('SIGTERM');
        await run.ended;
        expect(existsSync(tokenFile)).toBe(false);
      }
    }
  });
});

function prepareHome(prefix: string): { cwd: string; home: string } {
  const cwd = mkdtempSync(join(tmpdir(), `${prefix}-cwd-`));
  const home = mkdtempSync(join(tmpdir(), `${prefix}-home-`));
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

describe('built-in mcp serve remote authorization binary', () => {
  it('refuses a non-loopback bind with the loopback token file', () => {
    const { cwd, home } = prepareHome('test-product-mcp-refuse');
    const tokenFile = join(home, 'mcp-token');
    try {
      const result = spawnSync(
        process.execPath,
        [PRODUCT_BIN, 'mcp', 'serve', '--http-host', '0.0.0.0', '--http-token-file', tokenFile],
        { cwd, env: createBuiltInBinaryEnvironment(home), encoding: 'utf8' },
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('non-loopback address only with --http-public-url');
      expect(existsSync(tokenFile)).toBe(false);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('serves protected-resource metadata and challenges a request without a token', async () => {
    const { cwd, home } = prepareHome('test-product-mcp-remote');
    scratch.push(cwd, home);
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
    try {
      await diagnosed(run, /MCP HTTP listening on 127\.0\.0\.1:\d+ for https:/);
      const port = Number(run.stderr().match(/127\.0\.0\.1:(\d+)/)?.[1]);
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
      await diagnosed(run, /MCP HTTP refused: missing-token \(loopback\)/);
    } finally {
      run.child.kill('SIGTERM');
      await run.ended;
    }
  });
});
