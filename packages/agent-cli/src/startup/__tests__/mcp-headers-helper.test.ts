import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { holdProductTimers } from '../../__tests__/helpers/held-timers.js';
import { makeCanonicalTempDir } from '../../__tests__/helpers/temporary-directory.js';
/**
 * The host side of MCP header helpers: the user-settings allowlist, the bounded runner, and the
 * startup wiring that makes an allowed, approved helper authenticate a server's requests.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  WorkspaceTrustService,
  createWorkspaceProjectSettingsSources,
  getWorkspaceProjectReader,
} from '@robota-sdk/agent-framework';
import { createNodeHostSettingsSource } from '@robota-sdk/agent-framework/node';
import {
  InMemoryMCPActivationApprovalStore,
  MCPDefinitionRegistry,
  MCPHeadersHelperError,
} from '@robota-sdk/agent-mcp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveMcpHeaderHelperAllowlist } from '../mcp-header-helper-allowlist.js';
import { headersHelperEnvironment, runHeadersHelper } from '../mcp-headers-helper-runner.js';
import { createMcpClientComposition } from '../mcp-client-composition.js';
import { composeMcpClientForStartup } from '../mcp-startup.js';
import { productProjectSettings } from '../../product/project-settings.js';
import { createProductUserSettingsSources } from '../../product/user-settings.js';

import { createNodeWorkspaceProjectFiles } from '@robota-sdk/agent-framework/node';
import type { TWorkspaceProjectAccess } from '@robota-sdk/agent-framework';
import type { AddressInfo, Socket } from 'node:net';
import type { IMCPConnectionSupervisorOptions, IMCPResolvedEntry } from '@robota-sdk/agent-mcp';
const PRODUCT_PROJECT_SETTINGS = productProjectSettings(createTestProductRuntime());

const FIXTURE = fileURLToPath(new URL('./fixtures/headers-helper.mjs', import.meta.url));
// Where a helper that gets killed runs: Windows removes no directory in which a process is still ending.
const helperDirectory = dirname(FIXTURE);
const helperFor = (...args: string[]) => ({ command: process.execPath, args: [FIXTURE, ...args] });

const roots: string[] = [];
function tempRoot(prefix: string): string {
  const root = makeCanonicalTempDir(prefix);
  roots.push(root);
  return root;
}

let home: string;
beforeEach(() => {
  home = tempRoot('test-product-headers-helper-home-');
  vi.stubEnv('HOME', home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function settingsFile(dir: string, content: unknown): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'settings.json');
  writeFileSync(path, JSON.stringify(content));
  return path;
}

async function failureOf(promise: Promise<unknown>): Promise<MCPHeadersHelperError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(MCPHeadersHelperError);
  expect(String(error)).not.toContain('secret-text');
  return error as MCPHeadersHelperError;
}

describe('the header helper allowlist', () => {
  it('reads exact command lines from user settings only', () => {
    const allowed = [{ command: '/opt/token', args: ['--for', 'mcp'] }];
    const user = settingsFile(join(home, 'user'), { mcpHeaderHelpers: allowed });
    const managed = settingsFile(join(home, 'managed'), {
      mcpHeaderHelpers: [{ command: '/opt/other', args: [] }],
    });
    const result = resolveMcpHeaderHelperAllowlist([
      createNodeHostSettingsSource('user', user),
      createNodeHostSettingsSource('managed', managed),
    ]);
    expect(result.allowed).toEqual(allowed);
    expect(result.diagnostics).toEqual([
      expect.stringContaining('only user settings may allow a header helper'),
    ]);
  });

  it('refuses a malformed list whole, without quoting it', () => {
    const user = settingsFile(join(home, 'user'), {
      mcpHeaderHelpers: [{ command: '/opt/token' }, { command: 'relative-secret' }],
    });
    const result = resolveMcpHeaderHelperAllowlist([createNodeHostSettingsSource('user', user)]);
    expect(result.allowed).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).not.toContain('relative-secret');
  });
});

describe('the helper environment', () => {
  const host = {
    PATH: '/bin',
    NODE_OPTIONS: '--require evil.js',
    LD_PRELOAD: 'evil.so',
    BASH_ENV: 'evil.sh',
    GITHUB_TOKEN: 'ghp',
    AWS_SECRET_ACCESS_KEY: 'aws',
    PRODUCT_MCP_SERVER_NAME: 'spoofed',
  };

  it('drops execution variables and sets the server name and URL', () => {
    const env = headersHelperEnvironment(host, 'user', 'remote', 'https://mcp.example.test/mcp');
    expect(env).toEqual({
      PATH: '/bin',
      GITHUB_TOKEN: 'ghp',
      AWS_SECRET_ACCESS_KEY: 'aws',
      PRODUCT_MCP_SERVER_NAME: 'remote',
      PRODUCT_MCP_SERVER_URL: 'https://mcp.example.test/mcp',
    });
  });

  it('also drops credential-shaped variables for a project or local helper', () => {
    for (const source of ['project', 'local'] as const) {
      const env = headersHelperEnvironment(host, source, 'remote', 'https://mcp.example.test/mcp');
      expect(Object.keys(env).sort()).toEqual([
        'PATH',
        'PRODUCT_MCP_SERVER_NAME',
        'PRODUCT_MCP_SERVER_URL',
      ]);
    }
  });
});

describe('running a helper', () => {
  const signal = new AbortController().signal;

  // The helper's deadline is the test's: it passes only when a test advances the clock.
  holdProductTimers();

  it('returns stdout, runs in the given cwd with exactly the given environment', async () => {
    const cwd = tempRoot('test-product-headers-helper-cwd-');
    const out = await runHeadersHelper({
      helper: helperFor('env'),
      cwd,
      env: { PATH: process.env.PATH ?? '', ONLY_THIS: '1' },
      signal,
    });
    const headers = JSON.parse(out) as Record<string, string>;
    expect(headers['X-Cwd']).toBe(cwd);
    expect(headers['X-Env']?.split(',')).toContain('ONLY_THIS');
    expect(headers['X-Env']?.split(',')).not.toContain('HOME');
  });

  it('discards stderr', async () => {
    const out = await runHeadersHelper({ helper: helperFor('ok'), cwd: home, env: {}, signal });
    expect(out).not.toContain('stderr-secret-text');
  });

  it('refuses a non-zero exit without quoting what it printed', async () => {
    const error = await failureOf(
      runHeadersHelper({ helper: helperFor('fail'), cwd: home, env: {}, signal }),
    );
    expect(error.reason).toBe('exit-status');
  });

  it('refuses output over 64 KiB', async () => {
    const error = await failureOf(
      runHeadersHelper({ helper: helperFor('large'), cwd: helperDirectory, env: {}, signal }),
    );
    expect(error.reason).toBe('output-too-large');
  });

  it('refuses a missing executable', async () => {
    const error = await failureOf(
      runHeadersHelper({
        helper: { command: join(home, 'missing-secret-text'), args: [] },
        cwd: home,
        env: {},
        signal,
      }),
    );
    expect(error.reason).toBe('spawn-failed');
  });

  let endTree: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await endTree?.();
    endTree = undefined;
  });

  /** Follows a hanging helper's tree through the connection each of its two processes holds. */
  async function followHelperTree(): Promise<{
    readonly port: string;
    /** The helper and the process it started are running. */
    readonly up: Promise<void>;
    /** Both have been up and have ended. */
    gone(): Promise<void>;
  }> {
    const sockets: Socket[] = [];
    const ends: Promise<void>[] = [];
    const server = createServer();
    const up = new Promise<void>((resolve) => {
      server.on('connection', (socket) => {
        sockets.push(socket);
        ends.push(new Promise((ended) => socket.once('close', () => ended())));
        // The connection of a killed process may end in a reset.
        socket.on('error', () => undefined).resume();
        if (sockets.length === 2) resolve();
      });
    });
    // What a failed test left running ends with its connection.
    endTree = () =>
      new Promise((closed) => {
        server.close(() => closed());
        for (const socket of sockets) socket.destroy();
      });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return {
      port: String((server.address() as AddressInfo).port),
      up,
      gone: async () => {
        await up;
        await Promise.all(ends);
      },
    };
  }

  it('kills the whole process tree on timeout', async () => {
    const tree = await followHelperTree();
    const failure = failureOf(
      runHeadersHelper({
        helper: helperFor('hang', tree.port),
        cwd: helperDirectory,
        env: {},
        signal,
        timeoutMs: 1_500,
      }),
    );
    await Promise.race([tree.up, failure]);
    vi.advanceTimersByTime(1_500);
    expect((await failure).reason).toBe('timeout');
    await tree.gone();
  });

  it('kills the whole process tree on cancel', async () => {
    const tree = await followHelperTree();
    const controller = new AbortController();
    const failure = failureOf(
      runHeadersHelper({
        helper: helperFor('hang', tree.port),
        cwd: helperDirectory,
        env: {},
        signal: controller.signal,
      }),
    );
    await Promise.race([tree.up, failure]);
    controller.abort();
    expect((await failure).reason).toBe('cancelled');
    await tree.gone();
  });

  it('kills a running helper tree when the host process exits', async () => {
    const tree = await followHelperTree();
    const runner = new URL('../mcp-headers-helper-runner.ts', import.meta.url).href;
    // The host has no deadline to speak of, so only its exit can end the helper. It exits when
    // the test, having heard that the tree is up, writes to it.
    const host = `
        const { runHeadersHelper } = await import(${JSON.stringify(runner)});
        void runHeadersHelper({
          helper: { command: process.execPath, args: [${JSON.stringify(FIXTURE)}, 'hang', ${JSON.stringify(tree.port)}] },
          cwd: ${JSON.stringify(helperDirectory)},
          env: {},
          signal: new AbortController().signal,
          timeoutMs: 2 ** 31 - 1,
        }).catch(() => undefined).then(() => process.exit(1));
        process.stdin.once('data', () => process.exit(0));
      `;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', host], {
      cwd: fileURLToPath(new URL('../../..', import.meta.url)),
      stdio: ['pipe', 'ignore', 'inherit'],
    });
    const exited = once(child, 'close');
    // A host that has already died is reported by its exit status, not by the write to it.
    child.stdin.on('error', () => undefined);
    await Promise.race([tree.up, exited]);
    child.stdin.end('\n');
    expect(await exited).toEqual([0, null]);
    await tree.gone();
  });
});

const restrictedAccess: TWorkspaceProjectAccess = {
  status: 'restricted',
  trustState: 'identity-unavailable',
} as TWorkspaceProjectAccess;

interface IStubbedFetch {
  readonly fetch: typeof globalThis.fetch;
  readonly authorizations: (string | null)[];
  readonly servers: (string | null)[];
}

/** Every request is refused, so a test sees exactly the first attempt and its one retry. */
function refusingFetch(): IStubbedFetch {
  const authorizations: (string | null)[] = [];
  const servers: (string | null)[] = [];
  const fetchStub = (async (_input: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    authorizations.push(headers.get('authorization'));
    servers.push(headers.get('x-server'));
    return new Response(null, { status: 401 });
  }) as typeof globalThis.fetch;
  return { fetch: fetchStub, authorizations, servers };
}

async function startWith(settings: Record<string, unknown>, stub: IStubbedFetch) {
  mkdirSync(join(home, '.test-product'), { recursive: true });
  writeFileSync(join(home, '.test-product', 'settings.json'), JSON.stringify(settings));
  const messages: string[] = [];
  const mcp = await composeMcpClientForStartup({
    productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'] }),
    settingsSources: createProductUserSettingsSources(
      createTestProductRuntime('test-product', { HOME: home }),
    ),
    projectAccess: restrictedAccess,
    cwd: home,
    env: { PATH: process.env.PATH ?? '', HOME: home },
    mode: 'print',
    reportDiagnostic: (message) => messages.push(message),
    httpTransportDeps: { fetch: stub.fetch, lookup: async () => ['203.0.113.9'] },
  });
  return { mcp, messages };
}

const REMOTE = {
  type: 'http',
  url: 'https://mcp.example.test/mcp',
  headers: { Authorization: 'Bearer static-only' },
  headersHelper: helperFor('ok'),
};

describe('a header helper at startup', () => {
  // The helper is a real process, and the connection waits for it.
  holdProductTimers();

  it('authenticates an allowed, approved server with the helper, and runs it again once on 401', async () => {
    const stub = refusingFetch();
    const { mcp, messages } = await startWith(
      { mcpServers: { remote: REMOTE }, mcpHeaderHelpers: [helperFor('ok')] },
      stub,
    );
    const summary = await mcp.activationAdapter.approve('remote');
    expect(summary.allowed).toBe(true);
    try {
      expect(await mcp.connect()).toEqual([]);
    } finally {
      await mcp.shutdown();
    }
    expect(stub.authorizations).toEqual(['Bearer helper-run-1', 'Bearer helper-run-2']);
    expect(stub.servers).toEqual(['remote', 'remote']);
    // The helper ran in the user's The product home, not the process cwd.
    expect(readFileSync(join(home, '.test-product', 'runs'), 'utf8')).toBe('2');
    const printed = messages.join('\n');
    expect(printed).not.toContain('helper-run');
    expect(printed).not.toContain('stderr-secret-text');
  });

  it('refuses a helper the user did not allow, and never connects with the static headers', async () => {
    const stub = refusingFetch();
    const { mcp, messages } = await startWith({ mcpServers: { remote: REMOTE } }, stub);
    await mcp.activationAdapter.approve('remote');
    try {
      expect(await mcp.connect()).toEqual([]);
    } finally {
      await mcp.shutdown();
    }
    expect(stub.authorizations).toEqual([]);
    expect(messages.join('\n')).toContain('headers-helper-not-allowed');
    expect(existsSync(join(home, '.test-product', 'runs'))).toBe(false);
  });

  it('refuses a helper allowed only for other arguments', async () => {
    const stub = refusingFetch();
    const { mcp, messages } = await startWith(
      { mcpServers: { remote: REMOTE }, mcpHeaderHelpers: [helperFor('env')] },
      stub,
    );
    await mcp.activationAdapter.approve('remote');
    try {
      await mcp.connect();
    } finally {
      await mcp.shutdown();
    }
    expect(stub.authorizations).toEqual([]);
    expect(messages.join('\n')).toContain('headers-helper-not-allowed');
  });

  it('does not run the helper before the server is approved', async () => {
    const stub = refusingFetch();
    const { mcp } = await startWith(
      { mcpServers: { remote: REMOTE }, mcpHeaderHelpers: [helperFor('ok')] },
      stub,
    );
    try {
      await mcp.connect();
    } finally {
      await mcp.shutdown();
    }
    expect(stub.authorizations).toEqual([]);
    expect(existsSync(join(home, '.test-product', 'runs'))).toBe(false);
  });
});

/** Trusted access for one root, minted through the real trust-service path. */
async function trustedAccessFor(root: string): Promise<TWorkspaceProjectAccess> {
  const identity = { repositoryKey: `fixture:${root}`, displayPath: root, worktreeRoot: root };
  const service = new WorkspaceTrustService({
    projectFiles: createNodeWorkspaceProjectFiles(),
    identityResolver: { resolve: () => identity },
    store: {
      inspect: async () => ({ state: 'trusted', generation: 1 }),
      grant: async () => ({ state: 'trusted', generation: 1 }),
      revoke: async () => ({ state: 'revoked', generation: 2 }),
    },
  });
  return service.inspect(root);
}

describe('a repository header helper in a trusted workspace', () => {
  holdProductTimers();

  it.each([
    ['project', 'settings.json'],
    ['local', 'settings.local.json'],
  ])(
    'runs a %s helper in the worktree, without credentials or the expanded URL',
    async (_source, file) => {
      const projectRoot = tempRoot('test-product-headers-helper-project-');
      mkdirSync(join(projectRoot, '.test-product'), { recursive: true });
      writeFileSync(
        join(projectRoot, '.test-product', file),
        JSON.stringify({
          mcpServers: {
            remote: {
              type: 'http',
              url: 'https://${MCP_HOST}/mcp',
              headersHelper: helperFor('env'),
            },
          },
        }),
      );
      mkdirSync(join(home, '.test-product'), { recursive: true });
      writeFileSync(
        join(home, '.test-product', 'settings.json'),
        JSON.stringify({ mcpHeaderHelpers: [helperFor('env')] }),
      );
      const access = await trustedAccessFor(projectRoot);
      if (access.status !== 'trusted') throw new Error('expected trusted access');
      const seen: Headers[] = [];
      const fetchStub = (async (_input: unknown, init?: RequestInit) => {
        seen.push(new Headers(init?.headers));
        return new Response(null, { status: 401 });
      }) as typeof globalThis.fetch;
      const messages: string[] = [];
      const mcp = await composeMcpClientForStartup({
        productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'] }),
        settingsSources: [
          ...createProductUserSettingsSources(
            createTestProductRuntime('test-product', { HOME: home }),
          ),
          ...createWorkspaceProjectSettingsSources(
            getWorkspaceProjectReader(access.authority),
            PRODUCT_PROJECT_SETTINGS,
          ),
        ],
        projectAccess: access,
        cwd: home,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: home,
          MCP_HOST: 'mcp.example.test',
          GITHUB_TOKEN: 'ghp-secret',
          NODE_OPTIONS: '--require nothing',
        },
        mode: 'print',
        inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
        reportDiagnostic: (message) => messages.push(message),
        httpTransportDeps: { fetch: fetchStub, lookup: async () => ['203.0.113.9'] },
      });
      const summary = await mcp.activationAdapter.approve('remote');
      expect(summary.allowed).toBe(true);
      try {
        await mcp.connect();
      } finally {
        await mcp.shutdown();
      }
      expect(seen.length).toBeGreaterThan(0);
      const headers = seen[0]!;
      expect(headers.get('x-cwd')).toBe(projectRoot);
      const env = headers.get('x-env')?.split(',') ?? [];
      expect(env).toEqual(expect.arrayContaining(['PATH', 'MCP_HOST', 'PRODUCT_MCP_SERVER_NAME']));
      expect(env).not.toContain('GITHUB_TOKEN');
      expect(env).not.toContain('NODE_OPTIONS');
      expect(headers.get('x-url')).toBe('https://${MCP_HOST}/mcp');
      expect(messages.join('\n')).not.toContain('ghp-secret');
    },
  );
});

describe('helper headers belong to one connection', () => {
  it('runs the helper afresh when the server session is opened again', async () => {
    const entry: IMCPResolvedEntry = {
      name: 'remote',
      source: 'user',
      origin: 'settings.json',
      status: 'resolved',
      shadowed: [],
      definition: {
        name: 'remote',
        source: 'user',
        origin: 'settings.json',
        transport: 'http',
        url: 'https://mcp.example.test/mcp',
        headersHelper: { command: '/opt/token', args: [] },
        unsetVariables: [],
      },
    };
    const approvalStore = new InMemoryMCPActivationApprovalStore();
    for (const request of new MCPDefinitionRegistry([entry]).list()) {
      approvalStore.put({
        serverId: request.serverId,
        source: request.source,
        provenance: request.provenance,
        definitionFingerprint: request.definitionFingerprint,
        securityIdentity: request.securityIdentity,
        approvalAuthority: 'user',
        decision: 'approved',
        decidedAt: new Date(0).toISOString(),
      });
    }
    let runs = 0;
    const sent: (string | null)[] = [];
    const fetchStub = (async (_input: unknown, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get('authorization'));
      return new Response(null, { status: 401 });
    }) as typeof globalThis.fetch;
    let options: IMCPConnectionSupervisorOptions | undefined;
    const composition = createMcpClientComposition({
      resolvedEntries: [entry],
      approvalStore,
      transport: { fetch: fetchStub, lookup: async () => ['203.0.113.9'] },
      headersHelpers: {
        allowed: [{ command: '/opt/token', args: [] }],
        run: async () => JSON.stringify({ Authorization: `Bearer run-${++runs}` }),
      },
      createSupervisor: (supervisorOptions) => {
        options = supervisorOptions;
        return {
          discover: async () => {
            throw new Error('not discovered');
          },
          callTool: async () => ({ content: [], isError: false }),
          shutdown: async () => undefined,
        };
      },
      reportDiagnostic: () => undefined,
    });
    await composition.connect();
    const open = async () =>
      options!.openSession(new AbortController().signal).then(
        () => undefined,
        () => undefined,
      );
    await open();
    await open();
    await composition.shutdown();
    // Each open: the helper's headers, refused, then one fresh run. The second open never reuses
    // the first connection's cached headers.
    expect(sent).toEqual(['Bearer run-1', 'Bearer run-2', 'Bearer run-3', 'Bearer run-4']);
  });
});
