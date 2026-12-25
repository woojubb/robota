import { createTestTelemetryRuntime } from './helpers/product-runtime.js';
import { removeTestHome, startTestHomeBroker } from './helpers/test-home.js';
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalDirectory } from '@robota-sdk/agent-local-host';
import { startCli } from '../cli.js';
import type { IProviderDefinition } from '@robota-sdk/agent-core';
import { prepareLiveContentRedactor } from '../telemetry/live-content-redaction.js';
import { createConfiguredNodeOtlpLiveTelemetryPort } from '../telemetry/live-trace-otlp.js';
import { scriptedReplies } from './helpers/scripted-replies.js';

// The real port; the calls are recorded, because only an interactive terminal exports content.
vi.mock('../telemetry/live-trace-otlp.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telemetry/live-trace-otlp.js')>();
  return { ...actual, createConfiguredNodeOtlpLiveTelemetryPort: vi.fn(actual.createConfiguredNodeOtlpLiveTelemetryPort) };
});

const originalArgv = process.argv;
const originalHome = process.env.HOME;
const KEY_VARIABLE = 'PRODUCT_LIVE_CONTENT_TEST_KEY';
const API_KEY = 'content-test-api-key-9f8e7d';
let responseText = '';

const providerDefinition: IProviderDefinition = {
  type: 'livecontent-test',
  defaults: { model: 'test-model', apiKey: `$ENV:${KEY_VARIABLE}` },
  requiresApiKey: true,
  createProvider: () => scriptedReplies(responseText).provider,
};

/** Runs the CLI of this process from `cwd`: its exit is thrown and its output swallowed. */
function startIn(cwd: string, home: string): void {
  process.env.HOME = home;
  process.env[KEY_VARIABLE] = API_KEY;
  vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit:${String(code ?? 0)}`);
  }) as never);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  process.argv = ['node', 'test-product', '-p', 'what is in my notes', '--no-session-persistence'];
}

describe('CLI live content opt-in', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(createConfiguredNodeOtlpLiveTelemetryPort).mockClear();
    process.argv = originalArgv;
    process.env.HOME = originalHome;
    delete process.env[KEY_VARIABLE];
    for (const key of Object.keys(process.env)) if (key.startsWith('PRODUCT_TELEMETRY_')) delete process.env[key];
  });

  it('sends no content without a gate, and refuses content gates outside the interactive terminal', async () => {
    const home = mkdtempSync(join(tmpdir(), 'test-product-cli-live-content-home-'));
    responseText = `the key is ${API_KEY}; notes are in ${home}/notes.txt`;
    startIn(home, home);
    await startTestHomeBroker(home);

    const bodies: string[] = [];
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      expect(request.url).toBe('/v1/logs');
      bodies.push(Buffer.concat(chunks).toString('utf8'));
      response.writeHead(200, { 'content-type': 'application/x-protobuf' });
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
      const setTelemetry = (settings: Record<string, string>): void => {
        for (const [key, value] of Object.entries({
          PRODUCT_TELEMETRY_ENABLED: '1', PRODUCT_TELEMETRY_LOGS: 'otlp',
          PRODUCT_TELEMETRY_OTLP_PROTOCOL: 'http/protobuf',
          PRODUCT_TELEMETRY_OTLP_ENDPOINT: `http://127.0.0.1:${address.port}`, ...settings,
        })) process.env[key] = value;
      };
      setTelemetry({});
      await expect(startCli({productRuntime: createTestTelemetryRuntime(home),  providerDefinitions: [providerDefinition] })).rejects.toThrow('process.exit:0');
      expect(bodies).toHaveLength(1);
      expect(bodies.join('')).not.toMatch(/what is in my notes|the key is/u);

      // Only the interactive terminal records owner-typed prompts; print mode refuses content gates
      // instead of starting with them silently unused, and sends nothing.
      bodies.length = 0;
      const stderr = vi.mocked(process.stderr.write);
      stderr.mockClear();
      setTelemetry({ PRODUCT_TELEMETRY_LOG_USER_PROMPTS: '1', PRODUCT_TELEMETRY_LOG_ASSISTANT_RESPONSES: '1' });
      let error: unknown;
      try { await startCli({productRuntime: createTestTelemetryRuntime(home),  providerDefinitions: [providerDefinition] }); } catch (caught) { error = caught; }
      const reported = `${error instanceof Error ? error.message : String(error)} ${stderr.mock.calls.join(' ')}`;
      expect(reported).toMatch(/content capture is available only in the interactive terminal, not in print mode/u);
      expect(reported).not.toContain(API_KEY);
      expect(bodies).toEqual([]);

      // Tool content gates start only where the owner types, too.
      for (const key of Object.keys(process.env)) if (key.startsWith('PRODUCT_TELEMETRY_')) delete process.env[key];
      stderr.mockClear();
      setTelemetry({ PRODUCT_TELEMETRY_LOG_TOOL_ARGUMENTS: '1', PRODUCT_TELEMETRY_LOG_TOOL_OUTPUT: '1' });
      error = undefined;
      try { await startCli({productRuntime: createTestTelemetryRuntime(home),  providerDefinitions: [providerDefinition] }); } catch (caught) { error = caught; }
      const toolReported = `${error instanceof Error ? error.message : String(error)} ${stderr.mock.calls.join(' ')}`;
      expect(toolReported).toMatch(/content capture is available only in the interactive terminal, not in print mode/u);
      expect(toolReported).not.toMatch(/not yet supported/u);
      expect(bodies).toEqual([]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await removeTestHome(home);
    }
  });

  it('masks the workspace by the name the CLI was started with, which its canonical path does not tell', async () => {
    const home = canonicalDirectory(mkdtempSync(join(tmpdir(), 'test-product-cli-live-content-name-')));
    try {
      // A second name of the folder, as Windows has a short one for a long name; a junction needs no privilege there.
      const folder = join(home, 'folder-with-a-long-name');
      const startedIn = join(home, 'SECOND~1');
      mkdirSync(folder);
      symlinkSync(folder, startedIn, 'junction');
      responseText = 'done';
      startIn(startedIn, home);
      await startTestHomeBroker(home);
      await expect(startCli({ productRuntime: createTestTelemetryRuntime(home), providerDefinitions: [providerDefinition] })).rejects.toThrow('process.exit:0');

      const context = vi.mocked(createConfiguredNodeOtlpLiveTelemetryPort).mock.calls[0]?.[5];
      if (context === undefined) throw new Error('The CLI gave its telemetry no redaction.');
      const text = `${join(startedIn, 'a.ts')} ${join(folder, 'a.ts')}`;
      const masked = join('<workspace>', 'a.ts');
      expect(prepareLiveContentRedactor(context)(text, 2048, false).text).toBe(`${masked} ${masked}`);
    } finally {
      await removeTestHome(home);
    }
  });
});
