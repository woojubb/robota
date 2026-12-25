import {
  createBuiltInBinaryEnvironment,
  createBuiltInBinaryRuntime,
  createTestBinaryEnvironment,
} from '../helpers/product-runtime.js';
import { fromSource } from '../helpers/source-run.js';
import { NO_REQUEST_TIMEOUT } from '../helpers/start-deadline.js';
import { makeCanonicalTempDir } from '../helpers/temporary-directory.js';
import { removeTestHome, startTestHomeBroker } from '../helpers/test-home.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { describe, expect, it } from 'vitest';

const PRODUCT_BIN = fileURLToPath(new URL('../../../bin/agent.cjs', import.meta.url));
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cross-fidelity.jsonl');
const BIDIRECTIONAL_HOST = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'mcp-bidirectional-host.ts',
);
const BIDIRECTIONAL_LOG = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'mcp-bidirectional.jsonl',
);

async function startExternalMcpProbe(): Promise<{
  url: string;
  calls: { method: string; params?: Record<string, unknown> }[];
  failCalls: () => void;
  streamOpened: Promise<void>;
  streamClosed: Promise<void>;
  isStreamClosed: () => boolean;
  close: () => Promise<void>;
}> {
  const calls: { method: string; params?: Record<string, unknown> }[] = [];
  let failToolCalls = false;
  let streamIsClosed = false;
  let markStreamOpened: () => void = () => {};
  let markStreamClosed: () => void = () => {};
  const streamOpened = new Promise<void>((resolve) => (markStreamOpened = resolve));
  const streamClosed = new Promise<void>((resolve) => (markStreamClosed = resolve));
  const server = createServer(async (request, response) => {
    if (request.method === 'GET') {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
      });
      response.write(': ready\n\n');
      markStreamOpened();
      response.once('close', () => {
        streamIsClosed = true;
        markStreamClosed();
      });
      return;
    }
    let raw = '';
    for await (const chunk of request) raw += String(chunk);
    const message = raw
      ? (JSON.parse(raw) as {
          id?: string | number;
          method?: string;
          params?: Record<string, unknown>;
        })
      : {};
    if (message.method) calls.push({ method: message.method, params: message.params });
    if (message.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    if (message.method === 'tools/call' && failToolCalls) {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: { isError: true, content: [{ type: 'text', text: 'EXTERNAL_MCP_FAILURE' }] },
        }),
      );
      return;
    }
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'external-probe', version: '1' },
          }
        : message.method === 'tools/list'
          ? {
              tools: [
                {
                  name: 'echo',
                  description: 'Echo the external probe request',
                  inputSchema: {
                    type: 'object',
                    properties: { text: { type: 'string' } },
                    required: ['text'],
                  },
                },
              ],
            }
          : { content: [{ type: 'text', text: 'EXTERNAL_MCP_OK' }] };
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Missing probe listener');
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    calls,
    failCalls: () => {
      failToolCalls = true;
    },
    streamOpened,
    streamClosed,
    isStreamClosed: () => streamIsClosed,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('MCP serve through a synthetic host and the built-in binary', () => {
  it('serves and consumes MCP tools through one admitted product session', async () => {
    const server = await startExternalMcpProbe();
    const cwd = makeCanonicalTempDir('test-product-mcp-bidirectional-cwd-');
    const home = makeCanonicalTempDir('test-product-mcp-bidirectional-home-');
    await startTestHomeBroker(home);
    mkdirSync(join(home, '.test-product'), { recursive: true });
    writeFileSync(join(cwd, 'served-after-client-close.txt'), 'SERVED_STILL_READY');
    writeFileSync(
      join(home, '.test-product', 'settings.json'),
      JSON.stringify({
        currentProvider: 'anthropic',
        providers: {
          anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'mcp-dummy-key' },
        },
        mcpServers: { probe: { type: 'http', url: server.url } },
      }),
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        ...fromSource(BIDIRECTIONAL_HOST),
        '--allowed-tools',
        'probe__echo,Read',
        'mcp',
        'serve',
        '--session-log',
        BIDIRECTIONAL_LOG,
        '--no-session-persistence',
      ],
      cwd,
      env: createTestBinaryEnvironment(home),
      stderr: 'pipe',
    });
    const client = new Client({ name: 'bidirectional-test', version: '1' });
    let diagnostics = '';
    let carrierClosed = false;
    transport.stderr?.on('data', (chunk: Buffer) => {
      diagnostics += chunk.toString();
    });
    try {
      await client.connect(transport, NO_REQUEST_TIMEOUT).catch((error: unknown) => {
        throw new Error(`Bidirectional host refused startup: ${String(error)}\n${diagnostics}`);
      });
      const names = (await client.listTools(undefined, NO_REQUEST_TIMEOUT)).tools.map((tool) => tool.name);
      expect(names).toContain('probe__echo');
      expect(names).toContain('test-product_submit');
      const turn = await client.callTool({
        name: 'test-product_submit',
        arguments: { prompt: 'Use probe' },
      }, NO_REQUEST_TIMEOUT);
      expect(turn.isError, diagnostics).not.toBe(true);
      expect(JSON.stringify(turn)).toContain('BIDIRECTIONAL_COMPLETE');
      const turnCall = server.calls.find((call) => call.method === 'tools/call');
      expect(turnCall?.params).toEqual({ name: 'echo', arguments: { text: 'BIDIRECTIONAL_CALL' } });
      const directResult = await client.callTool({
        name: 'probe__echo',
        arguments: { text: 'DIRECT_CALL' },
      }, NO_REQUEST_TIMEOUT);
      expect(directResult.isError).not.toBe(true);
      expect(JSON.stringify(directResult)).toContain('EXTERNAL_MCP_OK');
      expect(server.calls.filter((call) => call.method === 'tools/call').at(-1)?.params).toEqual({
        name: 'echo',
        arguments: { text: 'DIRECT_CALL' },
      });
      await server.streamOpened;
      expect(server.isStreamClosed()).toBe(false);
      server.failCalls();
      const failedOutbound = await client.callTool({
        name: 'probe__echo',
        arguments: { text: 'FAIL_CALL' },
      }, NO_REQUEST_TIMEOUT);
      expect(failedOutbound.isError).toBe(true);
      expect(JSON.stringify(failedOutbound)).toContain('EXTERNAL_MCP_FAILURE');
      const servedAfterClientClose = await client.callTool({
        name: 'Read',
        arguments: { filePath: join(cwd, 'served-after-client-close.txt') },
      }, NO_REQUEST_TIMEOUT);
      expect(servedAfterClientClose.isError).not.toBe(true);
      expect(JSON.stringify(servedAfterClientClose)).toContain('SERVED_STILL_READY');
      await client.close();
      carrierClosed = true;
      await server.streamClosed;
      expect(server.isStreamClosed()).toBe(true);
    } finally {
      if (!carrierClosed) await client.close();
      await server.close();
      rmSync(cwd, { recursive: true, force: true });
      await removeTestHome(home);
    }
  });

  it('serves canonical tools, executes an allowed tool, denies a blocked tool and exits on stdin close', async () => {
    const cwd = makeCanonicalTempDir('test-product-mcp-cwd-');
    const home = makeCanonicalTempDir('test-product-mcp-home-');
    await startTestHomeBroker(home, createBuiltInBinaryRuntime(home));
    mkdirSync(join(home, '.robota'), { recursive: true });
    writeFileSync(
      join(home, '.robota', 'settings.json'),
      JSON.stringify({
        currentProvider: 'anthropic',
        providers: {
          anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'mcp-dummy-key' },
        },
      }),
    );
    writeFileSync(join(cwd, 'message.txt'), 'MCP_STDIO_OK');
    const serveArgs = [
      PRODUCT_BIN,
      '--allowed-tools',
      'Read',
      'mcp',
      'serve',
      '--session-log',
      FIXTURE,
      '--no-session-persistence',
    ];
    const env = createBuiltInBinaryEnvironment(home);
    // Control: without the deny, the same server lists `Shell`, so its absence below is the deny's doing.
    const control = new Client({ name: 'binary-test-control', version: '1' });
    await control.connect(
      new StdioClientTransport({ command: process.execPath, args: serveArgs, cwd, env }),
      NO_REQUEST_TIMEOUT,
    );
    try {
      const controlNames = (await control.listTools(undefined, NO_REQUEST_TIMEOUT)).tools.map((tool) => tool.name);
      expect(controlNames).toContain('Shell');
      expect(controlNames).toContain('Bash');
    } finally {
      await control.close();
    }
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [...serveArgs, '--denied-tools', 'Shell'],
      cwd,
      env,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'binary-test', version: '1' });
    let diagnostics = '';
    transport.stderr?.on('data', (chunk: Buffer) => {
      diagnostics += chunk.toString();
    });
    try {
      await client.connect(transport, NO_REQUEST_TIMEOUT);
      const names = (await client.listTools(undefined, NO_REQUEST_TIMEOUT)).tools.map((tool) => tool.name);
      expect(names).toContain('Read');
      expect(names).toContain('robota_submit');
      // A tool denied outright by name is withheld from the catalog rather than listed and then refused.
      expect(names).not.toContain('Shell');
      // `Bash` is an alias of the same shell tool, so denying `Shell` withholds it too.
      expect(names).not.toContain('Bash');
      const allowed = await client.callTool({
        name: 'Read',
        arguments: { filePath: join(cwd, 'message.txt') },
      }, NO_REQUEST_TIMEOUT);
      expect(allowed.isError).not.toBe(true);
      expect(JSON.stringify(allowed)).toContain('MCP_STDIO_OK');
      const denied = await client.callTool({ name: 'Shell', arguments: { command: 'true' } }, NO_REQUEST_TIMEOUT);
      expect(denied.isError).toBe(true);
      expect(JSON.stringify(denied)).toContain('Unknown tool: Shell');
      expect(diagnostics).not.toMatch(/MCP_STDIO_OK/);
    } finally {
      await client.close();
      rmSync(cwd, { recursive: true, force: true });
      await removeTestHome(home, createBuiltInBinaryRuntime(home));
    }
  });

  it('keeps startup refusal off stdout and exits nonzero', async () => {
    const home = makeCanonicalTempDir('test-product-mcp-invalid-home-');
    await startTestHomeBroker(home, createBuiltInBinaryRuntime(home));
    try {
      const child = spawn(process.execPath, [PRODUCT_BIN, 'mcp', 'serve', '--serve'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: createBuiltInBinaryEnvironment(home),
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      const exit = await new Promise<number | null>((resolve) => child.once('close', resolve));
      expect(exit).toBe(1);
      expect(stdout).toBe('');
      expect(stderr).toContain('cannot be combined');
    } finally {
      await removeTestHome(home, createBuiltInBinaryRuntime(home));
    }
  });

  it('refuses an untrusted Git workspace before connecting the carrier', async () => {
    const cwd = makeCanonicalTempDir('test-product-mcp-untrusted-cwd-');
    const home = makeCanonicalTempDir('test-product-mcp-untrusted-home-');
    await startTestHomeBroker(home, createBuiltInBinaryRuntime(home));
    execFileSync('git', ['init', '-q', cwd]);
    const child = spawn(process.execPath, [PRODUCT_BIN, 'mcp', 'serve'], {
      cwd,
      env: createBuiltInBinaryEnvironment(home),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    try {
      const exit = await new Promise<number | null>((resolve) => child.once('close', resolve));
      expect(exit).toBe(1);
      expect(stdout).toBe('');
      expect(stderr).toContain('Workspace trust is required');
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      rmSync(cwd, { recursive: true, force: true });
      await removeTestHome(home, createBuiltInBinaryRuntime(home));
    }
  });

  // Windows delivers no SIGTERM: the process ends there without running a handler.
  it.skipIf(process.platform === 'win32')('exits cleanly on SIGTERM after the carrier is ready', async () => {
    const cwd = makeCanonicalTempDir('test-product-mcp-signal-cwd-');
    const home = makeCanonicalTempDir('test-product-mcp-signal-home-');
    await startTestHomeBroker(home, createBuiltInBinaryRuntime(home));
    mkdirSync(join(home, '.robota'), { recursive: true });
    writeFileSync(
      join(home, '.robota', 'settings.json'),
      JSON.stringify({
        currentProvider: 'anthropic',
        providers: {
          anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'mcp-dummy-key' },
        },
      }),
    );
    const child = spawn(
      process.execPath,
      [PRODUCT_BIN, 'mcp', 'serve', '--session-log', FIXTURE, '--no-session-persistence'],
      {
        cwd,
        env: createBuiltInBinaryEnvironment(home),
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    const ready = new Promise<void>((resolve) => {
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
        if (stdout.includes('\n')) resolve();
      });
    });
    const exit = new Promise<number | null>((resolve) => child.once('close', resolve));
    try {
      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'signal-test', version: '1' },
          },
        }) + '\n',
      );
      await ready;
      expect(JSON.parse(stdout.split('\n')[0] ?? '')).toMatchObject({ id: 1, result: {} });
      child.kill('SIGTERM');
      expect(await exit).toBe(0);
      expect(
        stdout
          .trim()
          .split('\n')
          .every((line) => JSON.parse(line).jsonrpc === '2.0'),
      ).toBe(true);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      rmSync(cwd, { recursive: true, force: true });
      await removeTestHome(home, createBuiltInBinaryRuntime(home));
    }
  });
});
