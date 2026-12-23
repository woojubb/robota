/**
 * Provider-failure exit-code integration tests.
 *
 * Drives a real InteractiveSession with a provider whose chat() throws (the 401 class
 * observed in product verification) and asserts the headless transport surfaces the
 * failure: non-zero exit code and an error envelope/stderr message — never exit 0.
 */

import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConfigurationError, toProviderError } from '@robota-sdk/agent-core';
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';
import { NodeExecutionJournalStore, NodeSessionStore } from '@robota-sdk/agent-session/node';
import { InteractiveSession } from '../../../interactive/interactive-session.js';
import { afterEach, describe, expect, it } from 'vitest';

import { createHeadlessTransport } from '../headless-transport.js';
import { createTestFrameworkHost } from '../../../testing/framework-host.js';

import type { IInteractiveSessionStandardOptions } from '../../../interactive/interactive-session-options.js';
import type { TInteractiveSessionOptions } from '../../../interactive/interactive-session.js';
import type { TExecutionJournalRecord } from '@robota-sdk/agent-core';

/** The streams a Node composition root hands the headless runner; tests spy on them. */
const processOutput = { stdout: process.stdout, stderr: process.stderr };

const testHost = createTestFrameworkHost();

type TStandardSessionOptions = IInteractiveSessionStandardOptions;
type TTestProvider = Extract<TStandardSessionOptions['provider'], { chat: unknown }>;
type TResolvedConfig = NonNullable<TStandardSessionOptions['config']>;

const AUTH_FAILURE_MESSAGE =
  '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}';

function createConfig(): TResolvedConfig {
  return {
    defaultTrustLevel: 'moderate',
    language: 'en',
    provider: {
      name: 'failing-test-provider',
      model: 'failing-test-model',
      apiKey: 'test-key',
    },
    permissions: { allow: [], deny: [] },
    env: {},
  };
}

function createAuthFailingProvider(): TTestProvider {
  return {
    name: 'failing-test-provider',
    version: '1.0.0',
    async chat() {
      throw new Error(AUTH_FAILURE_MESSAGE);
    },
    async generateResponse() {
      return { content: 'unused' };
    },
    supportsTools() {
      return true;
    },
    validateConfig() {
      return true;
    },
  };
}

function captureStream(stream: NodeJS.WriteStream): { writes: string[]; restore(): void } {
  const writes: string[] = [];
  const originalWrite = stream.write;
  stream.write = ((chunk: string | Uint8Array, encodingOrCallback?: unknown) => {
    writes.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    if (typeof encodingOrCallback === 'function') {
      encodingOrCallback();
    }
    return true;
  }) as typeof stream.write;
  return {
    writes,
    restore() {
      stream.write = originalWrite;
    },
  };
}

describe('headless provider failure exit codes', () => {
  let cwd: string | undefined;

  afterEach(() => {
    if (cwd) rmSync(cwd, { recursive: true, force: true });
    cwd = undefined;
  });

  it('text format exits 1 and writes the auth failure to stderr', async () => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-headless-fail-')));
    const session = new InteractiveSession({
      host: testHost,
      cwd,
      provider: createAuthFailingProvider(),
      config: createConfig(),
      permissionMode: 'bypassPermissions',
      bare: true,
    });
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    try {
      const transport = createHeadlessTransport({
        output: processOutput,
        outputFormat: 'text',
        prompt: 'say hi',
      });
      session.attachTransport(transport);
      await transport.start();
      await transport.waitForCompletion();

      expect(transport.getExitCode()).toBe(1);
      expect(stderr.writes.join('')).toContain('Invalid API key.');
    } finally {
      stdout.restore();
      stderr.restore();
    }
  });

  it('json format exits 1 with subtype error and error_code api_error', async () => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-headless-fail-')));
    const session = new InteractiveSession({
      host: testHost,
      cwd,
      provider: createAuthFailingProvider(),
      config: createConfig(),
      permissionMode: 'bypassPermissions',
      bare: true,
    });
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    try {
      const transport = createHeadlessTransport({
        output: processOutput,
        outputFormat: 'json',
        prompt: 'say hi',
      });
      session.attachTransport(transport);
      await transport.start();
      await transport.waitForCompletion();

      expect(transport.getExitCode()).toBe(1);
      const parsed: unknown = JSON.parse(stdout.writes.join('').trim());
      expect(parsed).toMatchObject({
        type: 'result',
        subtype: 'error',
        error_code: 'api_error',
      });
    } finally {
      stdout.restore();
      stderr.restore();
    }
  });

  it('a failure whose prose says "abort" exits non-zero, not as a successful interruption', async () => {
    // The user-execution scenario, run by the harness: a provider failure of exactly the
    // shape 'connection aborted by peer' used to come back success: true, interrupted: true —
    // empty response, exit 0, nothing downstream able to tell it from a user interruption.
    //
    // SCENARIO COVERAGE, not a red-proof of this change: measured against develop's sources
    // this case already passes (the abort-prose misclassification fell to the earlier
    // isAbortFailure fix). What it pins is the end-to-end exit contract through a real
    // InteractiveSession and headless transport; the identity-preservation red-proofs live in
    // the agent-core unit tests beside execution-failure.ts.
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-headless-fail-')));
    const provider = createAuthFailingProvider();
    provider.chat = async () => {
      throw new Error('connection aborted by peer');
    };
    const session = new InteractiveSession({
      host: testHost,
      cwd,
      provider,
      config: createConfig(),
      permissionMode: 'bypassPermissions',
      bare: true,
    });
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    try {
      const transport = createHeadlessTransport({
        output: processOutput,
        outputFormat: 'text',
        prompt: 'say hi',
      });
      session.attachTransport(transport);
      await transport.start();
      await transport.waitForCompletion();

      expect(transport.getExitCode(), 'an abort-prose failure exited zero').toBe(1);
      expect(stderr.writes.join('')).toContain('connection aborted by peer');
    } finally {
      stdout.restore();
      stderr.restore();
    }
  });
});

/** What a vendor SDK rejects with for a response of `status`. */
function httpFailure(status: number, type: string, message: string): Error {
  const body = { type: 'error', error: { type, message } };
  return Object.assign(new Error(`${status} ${JSON.stringify(body)}`), { status, error: body });
}

/** A provider whose call ends as the adapters' do: the vendor's error, typed by `toProviderError`. */
function createRejectingProvider(error: Error): TTestProvider {
  const provider = createAuthFailingProvider();
  provider.chat = async () => {
    throw toProviderError(error, provider.name, 'Test chat failed');
  };
  return provider;
}

function createThrowingProvider(error: Error): TTestProvider {
  const provider = createAuthFailingProvider();
  provider.chat = async () => {
    throw error;
  };
  return provider;
}

describe('error_code of a failed headless run', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function tempRoot(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-headless-code-')));
    roots.push(root);
    return root;
  }

  /** The result line of one `--output-format json` run of a real session, after what `before` does. */
  async function runJson(
    options: Partial<TInteractiveSessionOptions>,
    before?: (session: InteractiveSession) => Promise<unknown>,
  ): Promise<{ exitCode: number; result: Record<string, unknown> }> {
    const stdout: string[] = [];
    const session = new InteractiveSession({
      host: testHost,
      cwd: tempRoot(),
      config: createConfig(),
      permissionMode: 'bypassPermissions',
      bare: true,
      defaultTools: [],
      ...options,
    } as TInteractiveSessionOptions);
    const transport = createHeadlessTransport({
      output: { stdout: { write: (text) => stdout.push(text) }, stderr: { write: () => true } },
      outputFormat: 'json',
      prompt: 'say hi',
    });
    await before?.(session);
    session.attachTransport(transport);
    await transport.start();
    await transport.waitForCompletion();
    // A session its setup kept from starting has nothing to shut down.
    await session.shutdown().catch(() => undefined);
    return {
      exitCode: transport.getExitCode(),
      result: JSON.parse(stdout.join('')) as Record<string, unknown>,
    };
  }

  function runWithSettings(read: () => string): ReturnType<typeof runJson> {
    return runJson({
      provider: createAuthFailingProvider(),
      config: undefined,
      userSettingsSources: [{ kind: 'host', scope: 'user', displayName: 'settings', read }],
    });
  }

  // The messages carry the words of the other two codes: what failed is told by the error, not by them.
  it.each<[string, Error]>([
    ['529 overloaded', httpFailure(529, 'overloaded_error', 'Overloaded')],
    ['500', httpFailure(500, 'api_error', 'Internal error during tool execution')],
    ['400 refused request', httpFailure(400, 'invalid_request_error', 'tools.0.name: too long')],
    ['404 unknown model', httpFailure(404, 'not_found_error', 'model: no-such-model')],
    ['429', httpFailure(429, 'rate_limit_error', 'Rate limit reached for this API key')],
    ['401 refused key', httpFailure(401, 'authentication_error', 'invalid x-api-key')],
    [
      'a dropped connection',
      new TypeError('fetch failed', {
        cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
      }),
    ],
  ])('reports a provider call that ended in %s as api_error', async (_failure, error) => {
    const { exitCode, result } = await runJson({ provider: createRejectingProvider(error) });
    expect(exitCode).toBe(1);
    expect(result).toEqual({
      type: 'result',
      result: '',
      session_id: expect.any(String),
      subtype: 'error',
      error_code: 'api_error',
    });
  });

  it('reports a provider that throws an error of its own as api_error', async () => {
    const provider = createThrowingProvider(
      new Error('The provider refused the tool list; check your API key'),
    );
    expect((await runJson({ provider })).result['error_code']).toBe('api_error');
  });

  it('reports a provider call ended by the idle timeout as api_error', async () => {
    const provider = createAuthFailingProvider();
    provider.chat = (_messages, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(options.signal?.reason));
      });
    const config = createConfig();
    const { exitCode, result } = await runJson({
      provider,
      config: { ...config, provider: { ...config.provider!, timeout: 20 } },
    });
    expect(exitCode).toBe(1);
    expect(result['error_code']).toBe('api_error');
  });

  it('reports a session with no configured provider as config_error', async () => {
    const { result } = await runJson({
      provider: createAuthFailingProvider(),
      setupRequired: true,
    });
    expect(result['error_code']).toBe('config_error');
  });

  it.each<[string, string]>([
    ['a current provider with no profile', '{"currentProvider":"main","providers":{}}'],
    [
      'a profile that names no model',
      '{"currentProvider":"main","providers":{"main":{"type":"x"}}}',
    ],
    ['settings that are not JSON', '{'],
    ['settings that do not hold', '{"permissions":{"allow":"Read"}}'],
    [
      'a hook the session cannot run',
      JSON.stringify({
        currentProvider: 'main',
        providers: { main: { type: 'x', model: 'm' } },
        hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'prompt', prompt: 'ok?' }] }] },
      }),
    ],
  ])('reports %s as config_error', async (_setup, text) => {
    expect((await runWithSettings(() => text)).result['error_code']).toBe('config_error');
  });

  it('reports settings that cannot be read as config_error', async () => {
    const { result } = await runWithSettings(() => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });
    expect(result['error_code']).toBe('config_error');
  });

  it('reports a tool list that names no tool as config_error', async () => {
    const { result } = await runJson({
      provider: createAuthFailingProvider(),
      allowedTools: ['*'],
    });
    expect(result['error_code']).toBe('config_error');
  });

  it('reports a provider whose call finds its configuration unusable as config_error', async () => {
    const provider = createThrowingProvider(
      new ConfigurationError('No output token limit is known for this model'),
    );
    expect((await runJson({ provider })).result['error_code']).toBe('config_error');
  });

  it('reports an execution the session cannot continue as tool_error', async () => {
    const journals = new NodeExecutionJournalStore(join(tempRoot(), 'sessions'), {
      sealing: 'plain',
    });
    await journals.forSession('crashed').append({
      kind: 'model-request',
      recordId: 'r1',
      executionId: 'exec_crashed',
      callId: 'c1',
      providerId: 'p',
      modelId: 'm',
      messages: [],
      options: {},
    } as TExecutionJournalRecord);
    const { provider } = createScriptedManagedProvider([], { name: 'managed', version: '1' });
    const { result } = await runJson({
      provider,
      execution: { journals: { forSession: () => journals.forSession('crashed') } },
    } as Partial<TInteractiveSessionOptions>);
    expect(result['error_code']).toBe('tool_error');
  });

  it('reports a conversation its failed turn ended as tool_error', async () => {
    const sessions = join(tempRoot(), 'sessions');
    const { provider } = createScriptedManagedProvider([{ fail: new Error('connection lost') }], {
      name: 'managed',
      version: '1',
      continuation: 'live',
    });
    const { result } = await runJson(
      {
        provider,
        sessionStore: new NodeSessionStore(sessions, { sealing: 'plain' }),
        execution: { journals: new NodeExecutionJournalStore(sessions, { sealing: 'plain' }) },
      } as Partial<TInteractiveSessionOptions>,
      (session) => session.submit('say hi').catch(() => undefined),
    );
    expect(result['error_code']).toBe('tool_error');
  });
});
