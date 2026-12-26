import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { mkdtemp, readFile, stat, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  waitForClose: vi.fn(),
  attach: vi.fn(),
  shutdown: vi.fn(),
  httpStart: vi.fn(),
  httpStop: vi.fn(),
  httpWaitForClose: vi.fn(),
  remoteOptions: vi.fn(),
  stdioOptions: vi.fn(),
  loopbackOptions: vi.fn(),
}));

vi.mock('@robota-sdk/agent-framework', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-framework')>()),
  buildRuntimeSession: () => ({ shutdown: mock.shutdown }),
}));
vi.mock('@robota-sdk/agent-transport/mcp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-transport/mcp')>()),
  createMcpTransport: (options: unknown) => {
    mock.stdioOptions(options);
    return {
      attach: mock.attach,
      start: mock.start,
      stop: mock.stop,
      waitForClose: mock.waitForClose,
    };
  },
  createMcpHttpHost: (options: unknown) => {
    mock.loopbackOptions(options);
    return { start: mock.httpStart, stop: mock.httpStop, waitForClose: mock.httpWaitForClose };
  },
  createMcpRemoteHttpHost: (options: unknown) => {
    mock.remoteOptions(options);
    return { start: mock.httpStart, stop: mock.httpStop, waitForClose: mock.httpWaitForClose };
  },
}));

import { runMcpServeMode } from '../mcp-serve-mode.js';
import { overrideProductSecureMode } from '../../product/session-sealing.js';
import { SecureSurfaceRefusedError } from '@robota-sdk/agent-local-host';
import { unlessEnded } from '../../__tests__/helpers/unless-ended.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import type { TInteractiveSessionOptions } from '@robota-sdk/agent-framework';
import type { IMcpRemoteHttpHostOptions } from '@robota-sdk/agent-transport/mcp';

const testHost = createTestFrameworkHost();

// The hoisted mocks outlive a test: each case counts, and waits for, only its own calls.
beforeEach(() => {
  for (const fn of Object.values(mock)) fn.mockReset();
});

/** Resolves once stderr carries the line a carrier writes after it has started serving. */
function announcedOnStderr() {
  let announced!: () => void;
  const announcement = new Promise<void>((resolve) => (announced = resolve));
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    if (String(chunk).startsWith('MCP HTTP listening')) announced();
    return true;
  });
  return { stderr, announcement };
}

const REMOTE = {
  host: '0.0.0.0',
  publicUrl: 'https://agents.example.test/test-product/mcp',
  issuer: 'https://auth.example.test',
  scopes: ['mcp:use'],
  allowedSubjects: ['alice'],
  trustedProxies: ['10.0.0.2'],
};

const servedOutput = () => ({ protocol: new PassThrough(), readerIsGone: () => false });

describe('MCP serve startup lifecycle', () => {
  it('tears down on SIGTERM even if transport startup has not completed', async () => {
    let started!: () => void;
    const starting = new Promise<void>((resolve) => (started = resolve));
    mock.start.mockImplementation(() => {
      started();
      return new Promise<void>(() => {});
    });
    mock.waitForClose.mockImplementation(() => new Promise<void>(() => {}));
    mock.stop.mockResolvedValue(undefined);
    mock.shutdown.mockResolvedValue(undefined);
    const previous = new Set(process.listeners('SIGTERM'));
    const running = runMcpServeMode(
      createTestProductRuntime(),
      { host: testHost } as TInteractiveSessionOptions,
      '1',
      servedOutput(),
    );
    await unlessEnded(starting, running);
    expect(mock.start).toHaveBeenCalledOnce();
    const listener = process.listeners('SIGTERM').find((entry) => !previous.has(entry));
    expect(listener).toBeDefined();
    listener?.('SIGTERM');
    await expect(running).resolves.toBeUndefined();
    expect(mock.stop).toHaveBeenCalledOnce();
    expect(mock.shutdown).toHaveBeenCalledOnce();
  });

  /** Runs HTTP mode until it serves, hands over its bearer file, then ends it with the signal. */
  async function serveWithBearerFile(serving: (tokenFile: string) => Promise<void>): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), 'test-product-mcp-http-'));
    const tokenFile = join(root, 'token');
    mock.httpStart.mockResolvedValue({ url: 'http://127.0.0.1:12345/mcp', token: 'secret-token' });
    mock.httpWaitForClose.mockImplementation(() => new Promise<void>(() => {}));
    mock.httpStop.mockResolvedValue(undefined);
    mock.shutdown.mockResolvedValue(undefined);
    const previous = new Set(process.listeners('SIGTERM'));
    const { stderr, announcement } = announcedOnStderr();
    try {
      const running = runMcpServeMode(
        createTestProductRuntime(),
        { host: testHost } as TInteractiveSessionOptions,
        '1',
        servedOutput(),
        {
          tokenFile,
        },
      );
      await unlessEnded(announcement, running);
      await serving(tokenFile);
      const listener = process.listeners('SIGTERM').find((entry) => !previous.has(entry));
      listener?.('SIGTERM');
      await running;
      await expect(access(tokenFile)).rejects.toThrow();
      expect(mock.httpStop).toHaveBeenCalledOnce();
    } finally {
      stderr.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  }

  it('writes the HTTP bearer file and removes it on signal', async () => {
    await serveWithBearerFile(async (tokenFile) => {
      expect(await readFile(tokenFile, 'utf8')).toBe('secret-token\n');
    });
  });

  // The bearer file is closed to others by its mode, which Windows does not have.
  it.skipIf(process.platform === 'win32')('keeps the HTTP bearer file owner-only', async () => {
    await serveWithBearerFile(async (tokenFile) => {
      expect((await stat(tokenFile)).mode & 0o777).toBe(0o600);
    });
  });

  it('tears down HTTP mode when a signal arrives before catalog validation completes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'test-product-mcp-http-pending-'));
    const tokenFile = join(root, 'token');
    let release: (() => void) | undefined;
    let started!: () => void;
    const starting = new Promise<void>((resolve) => (started = resolve));
    mock.httpStart.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ url: 'http://127.0.0.1:12345/mcp', token: 'secret-token' });
          started();
        }),
    );
    mock.httpStop.mockResolvedValue(undefined);
    mock.shutdown.mockResolvedValue(undefined);
    const previous = new Set(process.listeners('SIGTERM'));
    const running = runMcpServeMode(
      createTestProductRuntime(),
      { host: testHost } as TInteractiveSessionOptions,
      '1',
      servedOutput(),
      {
        tokenFile,
      },
    );
    try {
      await unlessEnded(starting, running);
      const listener = process.listeners('SIGTERM').find((entry) => !previous.has(entry));
      listener?.('SIGTERM');
      // Startup is still held, so this settles only if teardown does not wait for it.
      await expect(running).resolves.toBeUndefined();
    } finally {
      release?.();
      await running.catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  });

  it('serves remote authorization through an access-token verifier and a stderr audit', async () => {
    mock.httpStart.mockResolvedValue({
      listening: '0.0.0.0:8443',
      url: 'https://agents.example.test/test-product/mcp',
    });
    mock.httpWaitForClose.mockImplementation(() => new Promise<void>(() => {}));
    mock.httpStop.mockResolvedValue(undefined);
    mock.shutdown.mockResolvedValue(undefined);
    const { stderr, announcement } = announcedOnStderr();
    const previous = new Set(process.listeners('SIGTERM'));
    try {
      const running = runMcpServeMode(
        createTestProductRuntime(),
        { host: testHost } as TInteractiveSessionOptions,
        '1',
        servedOutput(),
        {
          port: 8443,
          remote: REMOTE,
        },
      );
      await unlessEnded(announcement, running);
      expect(mock.remoteOptions).toHaveBeenCalledOnce();
      const options = mock.remoteOptions.mock.calls[0]?.[0] as IMcpRemoteHttpHostOptions;
      expect(options).toMatchObject({
        host: '0.0.0.0',
        port: 8443,
        authorization: {
          publicUrl: REMOTE.publicUrl,
          issuer: REMOTE.issuer,
          scopes: REMOTE.scopes,
          trustedProxies: REMOTE.trustedProxies,
        },
      });
      expect(typeof options.authorization.verifier.verify).toBe('function');
      options.authorization.audit?.({
        refusal: 'bad-signature',
        remote: 'public',
        throttled: true,
      });
      expect(stderr).toHaveBeenCalledWith('MCP HTTP refused: bad-signature (public, throttled)\n');
      const listener = process.listeners('SIGTERM').find((entry) => !previous.has(entry));
      listener?.('SIGTERM');
      await running;
      expect(mock.httpStop).toHaveBeenCalled();
      expect(mock.shutdown).toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
    }
  });

  it('gives the reason a remote host was refused, though the session then fails to shut down', async () => {
    mock.remoteOptions.mockImplementation(() => {
      throw new Error('the public address is not https');
    });
    mock.shutdown.mockRejectedValue(new Error('a module did not stop'));
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await expect(
        runMcpServeMode(
          createTestProductRuntime(),
          { host: testHost } as TInteractiveSessionOptions,
          '1',
          servedOutput(),
          { port: 8443, remote: REMOTE },
        ),
      ).rejects.toThrow('the public address is not https');
      expect(stderr).toHaveBeenCalledWith(
        'MCP: the session did not shut down: a module did not stop\n',
      );
    } finally {
      stderr.mockRestore();
    }
  });

  it.each(['stdio', 'HTTP'])(
    'gives the reason the %s carrier failed, though what follows it fails too',
    async (carrier) => {
      const overHttp = carrier === 'HTTP';
      mock.start.mockResolvedValue(undefined);
      mock.httpStart.mockResolvedValue({ url: 'https://agents.example.test/mcp', listening: 'x' });
      mock[overHttp ? 'httpWaitForClose' : 'waitForClose'].mockRejectedValue(
        new Error('carrier broke'),
      );
      mock[overHttp ? 'httpStop' : 'stop'].mockRejectedValue(new Error('still open'));
      mock.shutdown.mockRejectedValue(new Error('a module did not stop'));
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      onTestFinished(() => stderr.mockRestore());

      await expect(
        runMcpServeMode(
          createTestProductRuntime(),
          { host: testHost } as TInteractiveSessionOptions,
          '1',
          servedOutput(),
          overHttp ? { remote: REMOTE } : {},
        ),
      ).rejects.toThrow('carrier broke');

      expect(stderr).toHaveBeenCalledWith('MCP: the carrier did not stop: still open\n');
      expect(stderr).toHaveBeenCalledWith(
        'MCP: the session did not shut down: a module did not stop\n',
      );
    },
  );

  it('refuses the loopback bearer file together with remote authorization', async () => {
    await expect(
      runMcpServeMode(
        createTestProductRuntime(),
        { host: testHost } as TInteractiveSessionOptions,
        '1',
        servedOutput(),
        {
          tokenFile: '/private/token',
          remote: REMOTE,
        },
      ),
    ).rejects.toThrow(/not accepted with remote authorization/);
    expect(mock.remoteOptions).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'passes the operator’s --ask-client choice (%s) to the stdio carrier and both HTTP hosts',
    async (askClient) => {
      // The switch belongs to the operator, so the carrier asks the client only when the
      // operator passed it, and an unchanged run passes nothing new.
      mock.start.mockResolvedValue(undefined);
      mock.waitForClose.mockResolvedValue(undefined);
      mock.stop.mockResolvedValue(undefined);
      mock.httpStart.mockResolvedValue({
        url: 'http://127.0.0.1:1/mcp',
        token: 't',
        listening: 'x',
      });
      mock.httpWaitForClose.mockResolvedValue(undefined);
      mock.httpStop.mockResolvedValue(undefined);
      mock.shutdown.mockResolvedValue(undefined);
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const root = await mkdtemp(join(tmpdir(), 'test-product-mcp-ask-'));
      const run = (http: Parameters<typeof runMcpServeMode>[4]) =>
        runMcpServeMode(
          createTestProductRuntime(),
          { host: testHost } as TInteractiveSessionOptions,
          '1',
          servedOutput(),
          http,
          askClient,
        );
      try {
        await run({});
        await run({ tokenFile: join(root, 'token') });
        await run({ remote: REMOTE });
      } finally {
        stderr.mockRestore();
        await rm(root, { recursive: true, force: true });
      }
      for (const factory of [mock.stdioOptions, mock.loopbackOptions, mock.remoteOptions]) {
        const options = factory.mock.calls[0]?.[0] as Record<string, unknown>;
        if (askClient) expect(options).toMatchObject({ askClient: true });
        else expect(options).not.toHaveProperty('askClient');
      }
    },
  );
});

describe('MCP over HTTP in secure mode', () => {
  it('is refused before the host starts, and writes no bearer file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'test-product-mcp-http-secure-'));
    const tokenFile = join(root, 'token');
    mock.httpStop.mockResolvedValue(undefined);
    mock.shutdown.mockResolvedValue(undefined);
    const runtime = createTestProductRuntime();
    overrideProductSecureMode(runtime, true);
    try {
      await expect(
        runMcpServeMode(
          runtime,
          { host: testHost } as TInteractiveSessionOptions,
          '1',
          servedOutput(),
          {
            tokenFile,
          },
        ),
      ).rejects.toBeInstanceOf(SecureSurfaceRefusedError);
      expect(mock.httpStart).not.toHaveBeenCalled();
      await expect(access(tokenFile)).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
