import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { NO_TIMEOUT } from '../../__tests__/helpers/start-deadline.js';
import { holdProductTimers } from '../../__tests__/helpers/held-timers.js';
import { makeCanonicalTempDir } from '../../__tests__/helpers/temporary-directory.js';
/**
 * `composeMcpClientForStartup` is the ONE function that turns product startup inputs
 * (settings sources, workspace-trust decision, `cwd`) into a live `IMcpClientComposition` — proof
 * that the `/mcp` port and the connected tool surface are reachable from something other than
 * `mcp-client-composition.test.ts`'s hand-built `resolvedEntries`.
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  WorkspaceTrustService,
  createRestrictedWorkspaceProjectAccess,
  createWorkspaceProjectSettingsSources,
  getWorkspaceProjectReader,
} from '@robota-sdk/agent-framework';
import { createNodeHostSettingsSource } from '@robota-sdk/agent-framework/node';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installDesktopFixture } from '../../__tests__/helpers/desktop-fixture.js';
import { matchesDesktopSelection, prepareDesktopComputerUse } from '../../desktop-computer-use.js';
import { parseCliArgs } from '../../utils/cli-args.js';
import { createFileMcpApprovalStore } from '../mcp-approval-file-store.js';
import { composeMcpClientForStartup } from '../mcp-startup.js';
import { productProjectSettings } from '../../product/project-settings.js';
import { createProductUserSettingsSources } from '../../product/user-settings.js';

import { createNodeWorkspaceProjectFiles } from '@robota-sdk/agent-framework/node';
import type {
  IWorkspaceIdentity,
  TSettingsSource,
  TWorkspaceProjectAccess,
} from '@robota-sdk/agent-framework';
const PRODUCT_PROJECT_SETTINGS = productProjectSettings(createTestProductRuntime());

const roots: string[] = [];

function tempRoot(prefix: string): string {
  const root = makeCanonicalTempDir(prefix);
  roots.push(root);
  return root;
}

function nodeFixtureEnvironment(home: string): Record<string, string> {
  return {
    HOME: home,
    ...(process.platform === 'win32'
      ? { SYSTEMROOT: process.env.SYSTEMROOT ?? process.env.SystemRoot ?? '' }
      : {}),
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// The stdio servers here are real processes, and the product bounds their start.
holdProductTimers();

function diagnosticsSink() {
  const messages: string[] = [];
  return { messages, reportDiagnostic: (message: string) => messages.push(message) };
}

/** Trusted access for one root, minted through the real trust-service path (no forged authority). */
async function trustedAccessFor(root: string): Promise<TWorkspaceProjectAccess> {
  const identity: IWorkspaceIdentity = {
    repositoryKey: `fixture:${root}`,
    displayPath: root,
    worktreeRoot: root,
  };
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

/** A trusted project's settings sources, minted through the real trust-service path. */
async function trustedProjectSettingsSources(root: string): Promise<readonly TSettingsSource[]> {
  const access = await trustedAccessFor(root);
  if (access.status !== 'trusted') throw new Error('Fixture trust service did not return trusted.');
  return createWorkspaceProjectSettingsSources(
    getWorkspaceProjectReader(access.authority),
    PRODUCT_PROJECT_SETTINGS,
  );
}

describe('composeMcpClientForStartup', () => {
  it.each(['observe', 'control'] as const)(
    'launches only the desktop selection for %s and rechecks live trust before dispatch',
    async (mode) => {
      const cwd = tempRoot('desktop-workspace-');
      const install = tempRoot('desktop-install-');
      const file = installDesktopFixture(install);
      const launch = prepareDesktopComputerUse(file);
      const args = launch.arguments(mode);
      expect(() => parseCliArgs([...args, '--open'])).toThrow();
      const { computerUse } = parseCliArgs(args);
      if (!computerUse || computerUse.mode !== mode) throw new Error('Missing desktop mode');
      const store = createFileMcpApprovalStore(join(install, 'approvals.json'));
      let generation = 1;
      const options = {
        productRuntime: createTestProductRuntime(),
        settingsSources: [],
        projectAccess: await trustedAccessFor(cwd),
        cwd,
        env: { ...nodeFixtureEnvironment(install), DISPLAY: 'fixture', UNSELECTED: 'must not pass' },
        mode: 'serve' as const,
        inspectTrust: async () => ({ state: 'trusted' as const, generation }),
        reportDiagnostic: () => undefined,
        startupMs: NO_TIMEOUT.timeoutMs,
        approvalStore: store,
        computerUse,
      };
      const mcp = await composeMcpClientForStartup(options);
      try {
        const [tool] = await mcp.connect();
        if (!tool) throw new Error('Expected the desktop MCP tool');
        expect(matchesDesktopSelection(computerUse, mcp.connectedToolProvenance.values())).toBe(true);
        expect(matchesDesktopSelection(
          { ...computerUse, mode: mode === 'observe' ? 'control' : 'observe' },
          mcp.connectedToolProvenance.values(),
        )).toBe(false);
        const call = () => tool.execute({}, { toolName: tool.getName(), parameters: {} });
        const result = await call();
        expect(result.success).toBe(true);
        expect(JSON.parse((result as { data: string }).data)).toEqual({
          args: mode === 'observe' ? ['--read-only'] : [],
          display: 'fixture',
        });
        generation++;
        expect((await call()).success).toBe(false);
        expect(store.list()).toEqual([]);
      } finally {
        await mcp.shutdown();
      }
      await expect(composeMcpClientForStartup({ ...options, mode: 'print' })).rejects.toThrow();
      await expect(composeMcpClientForStartup({
        ...options, projectAccess: await trustedAccessFor(install),
      })).rejects.toThrow();
      writeFileSync(join(install, 'settings.json'), JSON.stringify({
        mcpServers: { 'computer-use': { type: 'stdio', command: file } },
      }));
      await expect(composeMcpClientForStartup({
        ...options,
        settingsSources: [createNodeHostSettingsSource('user', join(install, 'settings.json'))],
      })).rejects.toThrow(/conflicting server/u);
      writeFileSync(file, 'replaced');
      await expect(composeMcpClientForStartup(options)).rejects.toThrow();
    },
  );

  it('connects a settings-defined stdio server with test-product Agent client identity', async () => {
    const cwd = tempRoot('test-product-mcp-startup-live-');
    const userHome = tempRoot('test-product-mcp-startup-live-home-');
    const fixture = fileURLToPath(
      new URL('../../../../agent-mcp/examples/stdio-fixture-server.mjs', import.meta.url),
    );
    const args = [fixture, 'client-info'];
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({
        mcpServers: { local: { type: 'stdio', command: process.execPath, args, cwd } },
      }),
    );
    const { messages, reportDiagnostic } = diagnosticsSink();
    const mcp = await composeMcpClientForStartup({
      productRuntime: createTestProductRuntime(),
      settingsSources: createProductUserSettingsSources(
        createTestProductRuntime('test-product', { HOME: userHome }),
      ),
      projectAccess: await trustedAccessFor(cwd),
      cwd,
      env: {},
      mode: 'interactive',
      inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
      reportDiagnostic,
      startupMs: NO_TIMEOUT.timeoutMs,
      stdioAuthorities: {
        local: {
          allowedRoot: cwd,
          generation: 'host-1',
          executables: [{ command: process.execPath, args: [args] }],
          environment: nodeFixtureEnvironment(userHome),
        },
      },
    });
    expect(mcp.contributionDescriptors).toMatchObject([
      {
        schemaVersion: 1,
        identity: 'local',
        source: { kind: 'mcp' },
        contributions: [{ kind: 'mcp', requiredCapabilities: ['mcp-client', 'stdio-authority'] }],
        lifecycle: { activation: 'unadmitted', activeCalls: 'host-owned' },
      },
    ]);
    await mcp.activationAdapter.approve('local');
    try {
      const tools = await mcp.connect();
      expect(messages).toEqual([]);
      expect(tools.map((tool) => tool.getName())).toEqual([
        'local__ping',
        'test_product_command_read_mcp_result',
      ]);
      const tool = tools[0];
      if (tool === undefined) throw new Error('Expected admitted stdio tool');
      const result = await tool.execute({}, { toolName: 'local__ping', parameters: {} });
      expect(result.success).toBe(true);
      expect(JSON.stringify(result)).toContain('test-product-agent');
      expect(mcp.connectedToolProvenance.get('local__ping')?.sourceName).toBe('ping');
    } finally {
      await mcp.shutdown();
    }
  });

  it.each([
    ['interactive', undefined, true],
    ['serve', undefined, true],
    ['print', undefined, false],
    ['serve', false, false],
  ] as const)(
    'declares elicitation to a server in %s mode (askSurface %s) → %s',
    async (mode, askSurface, declared) => {
      const cwd = tempRoot('test-product-mcp-startup-elicit-');
      const userHome = tempRoot('test-product-mcp-startup-elicit-home-');
      const fixture = fileURLToPath(
        new URL('../../../../agent-mcp/examples/stdio-fixture-server.mjs', import.meta.url),
      );
      const args = [fixture, 'client-capabilities'];
      mkdirSync(join(userHome, '.test-product'), { recursive: true });
      writeFileSync(
        join(userHome, '.test-product', 'settings.json'),
        JSON.stringify({
          mcpServers: { local: { type: 'stdio', command: process.execPath, args, cwd } },
        }),
      );
      const mcp = await composeMcpClientForStartup({
        productRuntime: createTestProductRuntime(),
        settingsSources: createProductUserSettingsSources(
          createTestProductRuntime('test-product', { HOME: userHome }),
        ),
        projectAccess: await trustedAccessFor(cwd),
        cwd,
        env: {},
        mode,
        ...(askSurface === undefined ? {} : { askSurface }),
        inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
        reportDiagnostic: () => undefined,
        startupMs: NO_TIMEOUT.timeoutMs,
        stdioAuthorities: {
          local: {
            allowedRoot: cwd,
            generation: 'host-1',
            executables: [{ command: process.execPath, args: [args] }],
            environment: nodeFixtureEnvironment(userHome),
          },
        },
      });
      await mcp.activationAdapter.approve('local');
      try {
        const [tool] = await mcp.connect();
        if (tool === undefined) throw new Error('Expected admitted stdio tool');
        const result = await tool.execute({}, { toolName: 'local__ping', parameters: {} });
        expect(result.success).toBe(true);
        const capabilities = JSON.parse((result as { data: string }).data) as Record<
          string,
          unknown
        >;
        if (declared) expect(capabilities['elicitation']).toEqual({ form: {} });
        else expect(capabilities).not.toHaveProperty('elicitation');
      } finally {
        await mcp.shutdown();
      }
    },
  );

  it.each([
    ['serve', true, true],
    ['serve', undefined, false],
    ['serve', false, false],
    ['interactive', true, false],
    ['interactive', undefined, false],
    ['print', true, false],
  ] as const)(
    'declares the UI extension to a server in %s mode (appSurface %s) → %s',
    async (mode, appSurface, declared) => {
      const cwd = tempRoot('test-product-mcp-startup-apps-');
      const userHome = tempRoot('test-product-mcp-startup-apps-home-');
      const fixture = fileURLToPath(
        new URL('../../../../agent-mcp/examples/stdio-fixture-server.mjs', import.meta.url),
      );
      const args = [fixture, 'client-capabilities'];
      mkdirSync(join(userHome, '.test-product'), { recursive: true });
      writeFileSync(
        join(userHome, '.test-product', 'settings.json'),
        JSON.stringify({
          mcpServers: { local: { type: 'stdio', command: process.execPath, args, cwd } },
        }),
      );
      const mcp = await composeMcpClientForStartup({
        productRuntime: createTestProductRuntime(),
        settingsSources: createProductUserSettingsSources(
          createTestProductRuntime('test-product', { HOME: userHome }),
        ),
        projectAccess: await trustedAccessFor(cwd),
        cwd,
        env: {},
        mode,
        ...(appSurface === undefined ? {} : { appSurface }),
        inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
        reportDiagnostic: () => undefined,
        startupMs: NO_TIMEOUT.timeoutMs,
        stdioAuthorities: {
          local: {
            allowedRoot: cwd,
            generation: 'host-1',
            executables: [{ command: process.execPath, args: [args] }],
            environment: nodeFixtureEnvironment(userHome),
          },
        },
      });
      await mcp.activationAdapter.approve('local');
      try {
        const [tool] = await mcp.connect();
        if (tool === undefined) throw new Error('Expected admitted stdio tool');
        const result = await tool.execute({}, { toolName: 'local__ping', parameters: {} });
        expect(result.success).toBe(true);
        const capabilities = JSON.parse((result as { data: string }).data) as Record<
          string,
          unknown
        >;
        if (declared) {
          expect(capabilities['extensions']).toEqual({
            'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
          });
        } else {
          expect(capabilities).not.toHaveProperty('extensions');
        }
      } finally {
        await mcp.shutdown();
      }
    },
  );

  it.each(['interactive', 'serve', 'print'] as const)(
    'revalidates a live settings source before dispatch in %s mode',
    async (mode) => {
      for (const change of ['remove', 'replace'] as const) {
        const cwd = tempRoot('mcp-source-lifecycle-');
        const userHome = tempRoot('mcp-source-lifecycle-home-');
        const runtime = createTestProductRuntime('test-product', { HOME: userHome });
        const fixture = fileURLToPath(
          new URL('../../../../agent-mcp/examples/stdio-fixture-server.mjs', import.meta.url),
        );
        const args = [fixture];
        mkdirSync(join(userHome, '.test-product'), { recursive: true });
        const settingsPath = join(userHome, '.test-product', 'settings.json');
        const server = { type: 'stdio', command: process.execPath, args, cwd };
        writeFileSync(settingsPath, JSON.stringify({ mcpServers: { local: server } }));
        const mcp = await composeMcpClientForStartup({
          productRuntime: runtime,
          settingsSources: createProductUserSettingsSources(runtime),
          projectAccess: await trustedAccessFor(cwd),
          cwd,
          env: {},
          mode,
          inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
          reportDiagnostic: () => undefined,
          startupMs: NO_TIMEOUT.timeoutMs,
          stdioAuthorities: {
            local: {
              allowedRoot: cwd,
              generation: 'host-1',
              executables: [{ command: process.execPath, args: [args] }],
              environment: nodeFixtureEnvironment(userHome),
            },
          },
        });
        await mcp.activationAdapter.approve('local');
        try {
          const [tool] = await mcp.connect();
          expect(
            await tool!.execute({}, { toolName: tool!.getName(), parameters: {} }),
          ).toMatchObject({ success: true, data: 'pong' });
          writeFileSync(
            settingsPath,
            JSON.stringify(
              change === 'remove'
                ? {}
                : {
                    mcpServers: { local: { ...server, args: [fixture, 'client-info'] } },
                  },
            ),
          );
          expect(
            await tool!.execute({}, { toolName: tool!.getName(), parameters: {} }),
          ).toMatchObject({ success: false });
        } finally {
          await mcp.shutdown();
        }
      }
    },
  );

  it.each(['revoked', 'replaced'] as const)(
    'refuses new calls after workspace trust is %s',
    async (change) => {
      const cwd = tempRoot('mcp-workspace-lifecycle-');
      const userHome = tempRoot('mcp-workspace-lifecycle-home-');
      const runtime = createTestProductRuntime('test-product', { HOME: userHome });
      const fixture = fileURLToPath(
        new URL('../../../../agent-mcp/examples/stdio-fixture-server.mjs', import.meta.url),
      );
      const args = [fixture];
      mkdirSync(join(cwd, '.test-product'), { recursive: true });
      writeFileSync(
        join(cwd, '.test-product', 'settings.json'),
        JSON.stringify({
          mcpServers: { local: { type: 'stdio', command: process.execPath, args, cwd } },
        }),
      );
      let snapshot: { state: 'trusted' | 'revoked'; generation: number } = {
        state: 'trusted',
        generation: 1,
      };
      const mcp = await composeMcpClientForStartup({
        productRuntime: runtime,
        settingsSources: await trustedProjectSettingsSources(cwd),
        projectAccess: await trustedAccessFor(cwd),
        cwd,
        env: {},
        mode: 'interactive',
        inspectTrust: async () => snapshot,
        reportDiagnostic: () => undefined,
        startupMs: NO_TIMEOUT.timeoutMs,
        stdioAuthorities: {
          local: {
            allowedRoot: cwd,
            generation: 'host-1',
            executables: [{ command: process.execPath, args: [args] }],
            environment: nodeFixtureEnvironment(userHome),
          },
        },
      });
      await mcp.activationAdapter.approve('local');
      try {
        const [tool] = await mcp.connect();
        expect(
          await tool!.execute({}, { toolName: tool!.getName(), parameters: {} }),
        ).toMatchObject({ success: true, data: 'pong' });
        snapshot = { state: change === 'revoked' ? 'revoked' : 'trusted', generation: 2 };
        expect(
          await tool!.execute({}, { toolName: tool!.getName(), parameters: {} }),
        ).toMatchObject({ success: false });
      } finally {
        await mcp.shutdown();
      }
    },
  );

  it('connects at the next start a server approved in an earlier one', async () => {
    const cwd = tempRoot('test-product-mcp-startup-durable-');
    const userHome = tempRoot('test-product-mcp-startup-durable-home-');
    const fixture = fileURLToPath(
      new URL('../../../../agent-mcp/examples/stdio-fixture-server.mjs', import.meta.url),
    );
    const args = [fixture, 'client-info'];
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({
        mcpServers: { local: { type: 'stdio', command: process.execPath, args, cwd } },
      }),
    );
    const approvalsPath = join(userHome, '.test-product', 'mcp-approvals.json');
    const start = async () =>
      composeMcpClientForStartup({
        productRuntime: createTestProductRuntime(),
        settingsSources: createProductUserSettingsSources(
          createTestProductRuntime('test-product', { HOME: userHome }),
        ),
        projectAccess: await trustedAccessFor(cwd),
        cwd,
        env: {},
        mode: 'interactive',
        inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
        reportDiagnostic: () => undefined,
        approvalStore: createFileMcpApprovalStore(approvalsPath),
        startupMs: NO_TIMEOUT.timeoutMs,
        stdioAuthorities: {
          local: {
            allowedRoot: cwd,
            generation: 'host-1',
            executables: [{ command: process.execPath, args: [args] }],
            environment: nodeFixtureEnvironment(userHome),
          },
        },
      });

    const first = await start();
    await first.activationAdapter.approve('local');
    await first.shutdown();

    const second = await start();
    try {
      const tools = await second.connect();
      expect(tools.map((tool) => tool.getName())).toContain('local__ping');
    } finally {
      await second.shutdown();
    }
  });

  it('forwards host stdio authority separately from settings into command admission', async () => {
    const cwd = tempRoot('test-product-mcp-startup-stdio-');
    const userHome = tempRoot('test-product-mcp-startup-stdio-home-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({
        mcpServers: {
          weather: {
            type: 'stdio',
            command: process.execPath,
            args: ['--unapproved-argument'],
            cwd,
          },
        },
      }),
    );
    const { messages, reportDiagnostic } = diagnosticsSink();
    const mcp = await composeMcpClientForStartup({
      productRuntime: createTestProductRuntime(),
      settingsSources: createProductUserSettingsSources(
        createTestProductRuntime('test-product', { HOME: userHome }),
      ),
      projectAccess: await trustedAccessFor(cwd),
      cwd,
      env: {},
      mode: 'interactive',
      inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
      reportDiagnostic,
      startupMs: NO_TIMEOUT.timeoutMs,
      stdioAuthorities: {
        weather: {
          allowedRoot: cwd,
          generation: 'host-1',
          executables: [{ command: process.execPath, args: [[]] }],
        },
      },
    });
    await mcp.activationAdapter.approve('weather');
    expect(await mcp.connect()).toEqual([]);
    expect(messages.join('\n')).toContain('refused');
    expect(messages.join('\n')).not.toContain('host authority');
    expect(messages.join('\n')).not.toContain('--unapproved-argument');
    await mcp.shutdown();
  });

  it('ends a pending initialization at the limit the host supplied', async () => {
    const cwd = tempRoot('test-product-mcp-startup-limit-');
    const runtime = createTestProductRuntime('test-product', { HOME: cwd });
    mkdirSync(join(cwd, '.test-product'), { recursive: true });
    writeFileSync(
      join(cwd, '.test-product', 'settings.json'),
      JSON.stringify({
        mcpServers: { weather: { type: 'http', url: 'https://mcp.example.com/weather' } },
      }),
    );
    const { messages, reportDiagnostic } = diagnosticsSink();
    let requested!: (signal: AbortSignal) => void;
    const started = new Promise<AbortSignal>((resolve) => { requested = resolve; });
    const mcp = await composeMcpClientForStartup({
      productRuntime: runtime,
      settingsSources: createProductUserSettingsSources(runtime),
      projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', cwd),
      cwd,
      env: {},
      mode: 'print',
      startupMs: 47,
      httpTransportDeps: {
        lookup: async () => ['203.0.113.9'],
        fetch: async (_url, init) => {
          const signal = init?.signal;
          if (!signal) throw new Error('Initialization must be cancellable');
          requested(signal);
          return new Promise<Response>((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        },
      },
      reportDiagnostic,
    });
    try {
      await mcp.activationAdapter.approve('weather');
      const connected = mcp.connect();
      const signal = await Promise.race([
        started,
        connected.then(() => { throw new Error(messages.join('\n')); }),
      ]);
      await vi.advanceTimersByTimeAsync(46);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
      expect(await connected).toEqual([]);
      expect(messages.join('\n')).toContain('weather');
    } finally {
      await mcp.shutdown();
    }
  });

  it('lists a resolved http definition sourced from a fake settings source, given trusted access', async () => {
    const cwd = tempRoot('test-product-mcp-startup-trusted-');
    const userHome = tempRoot('test-product-mcp-startup-user-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({
        mcpServers: { weather: { type: 'http', url: 'https://mcp.example.com/weather' } },
      }),
    );

    const { messages, reportDiagnostic } = diagnosticsSink();

    const mcp = await composeMcpClientForStartup({
      productRuntime: createTestProductRuntime(),
      settingsSources: createProductUserSettingsSources(
        createTestProductRuntime('test-product', { HOME: userHome }),
      ),
      projectAccess: await trustedAccessFor(cwd),
      cwd,
      env: process.env,
      mode: 'interactive',
      reportDiagnostic,
      inspectTrust: async () => ({ state: 'trusted', generation: 5 }),
    });

    const list = mcp.activationAdapter.list();
    expect(list.map((summary) => summary.serverId)).toContain('weather');
    expect(list.find((summary) => summary.serverId === 'weather')?.source).toBe('user');
    expect(messages).toEqual([]);
  });

  // An unreadable source (here, a user-layer `mcpServers` that
  // is not an object) must still surface through the LIVE `/mcp` port — not only as a one-time
  // startup diagnostic. `user` is NOT the managed tier, so this is the purely-informational case: a
  // higher-precedence, well-formed layer (`project`) still resolves normally. The managed-tier
  // fail-closed case is exercised separately below.
  it('surfaces an unreadable source through activationAdapter.sourceProblems, beside a resolved server', async () => {
    const userHome = tempRoot('test-product-mcp-startup-unreadable-user-');
    const projectRoot = tempRoot('test-product-mcp-startup-unreadable-project-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({ mcpServers: 'not an object' }),
    );
    mkdirSync(join(projectRoot, '.test-product'), { recursive: true });
    writeFileSync(
      join(projectRoot, '.test-product', 'settings.json'),
      JSON.stringify({
        mcpServers: { weather: { type: 'http', url: 'https://mcp.example.com/weather' } },
      }),
    );

    const { reportDiagnostic } = diagnosticsSink();

    const mcp = await composeMcpClientForStartup({
      productRuntime: createTestProductRuntime(),
      settingsSources: [
        ...createProductUserSettingsSources(
          createTestProductRuntime('test-product', { HOME: userHome }),
        ),
        ...(await trustedProjectSettingsSources(projectRoot)),
      ],
      projectAccess: await trustedAccessFor(projectRoot),
      cwd: projectRoot,
      env: process.env,
      mode: 'interactive',
      reportDiagnostic,
      inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
    });

    const list = mcp.activationAdapter.list();
    expect(list.map((summary) => summary.serverId)).toContain('weather');

    const sourceProblems = mcp.activationAdapter.sourceProblems?.() ?? [];
    expect(sourceProblems).toHaveLength(1);
    expect(sourceProblems[0]).toMatchObject({
      source: 'user',
      reason: '`mcpServers` is not an object',
    });
  });

  // Fail-closed: when the MANAGED tier specifically
  // is entirely unreadable, `list()` must NOT show a project-defined server as active — end to end,
  // through the exact port `/mcp status` reads (`ICommandMCPActivationAdapter`) — while
  // `sourceProblems()` still names the managed source. `user`-tier unreadability (the test above)
  // does not have this effect; only the highest-trust tier does.
  it('blocks a project-source server end to end when the managed tier is entirely unreadable', async () => {
    const managedRoot = tempRoot('test-product-mcp-startup-managed-unreadable-');
    const projectRoot = tempRoot('test-product-mcp-startup-managed-unreadable-project-');
    const managedPath = join(managedRoot, 'managed-policy.json');
    writeFileSync(managedPath, JSON.stringify({ mcpServers: 'not an object' }));
    mkdirSync(join(projectRoot, '.test-product'), { recursive: true });
    writeFileSync(
      join(projectRoot, '.test-product', 'settings.json'),
      JSON.stringify({
        mcpServers: { weather: { type: 'http', url: 'https://mcp.example.com/weather' } },
      }),
    );

    const { reportDiagnostic } = diagnosticsSink();

    const mcp = await composeMcpClientForStartup({
      productRuntime: createTestProductRuntime(),
      settingsSources: [
        createNodeHostSettingsSource('managed', managedPath),
        ...(await trustedProjectSettingsSources(projectRoot)),
      ],
      projectAccess: await trustedAccessFor(projectRoot),
      cwd: projectRoot,
      env: process.env,
      mode: 'interactive',
      reportDiagnostic,
      inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
    });

    const list = mcp.activationAdapter.list();
    const weather = list.find((summary) => summary.serverId === 'weather');
    // `weather` never became an activation candidate at all: `resolveByPrecedence` marked it
    // `unresolved` (blocked), so `MCPDefinitionRegistry.list()` — which only offers `resolved`,
    // enabled entries — never includes it.
    expect(weather).toBeUndefined();

    const sourceProblems = mcp.activationAdapter.sourceProblems?.() ?? [];
    expect(sourceProblems).toHaveLength(1);
    expect(sourceProblems[0]).toMatchObject({
      source: 'managed',
      reason: '`mcpServers` is not an object',
      // `weather` never appears in `list()` at all, so `blockedServerNames` is
      // the ONLY place this port says it exists and why it is not active.
      blockedServerNames: ['weather'],
    });
  });

  // A blocked entry's reason lives only on the `IMCPResolvedEntry` itself
  // (`resolveByPrecedence` synthesizes it) — it never appears in `resolveMcpDefinitions`'s flat
  // `problems` list, so the ORIGINAL startup diagnostic loop (which only walks `problems`) silently
  // dropped it. `composeMcpClientForStartup` must separately walk `entries` for blocked ones.
  it('reports a blocked server on the diagnostics sink, naming it and that managed blocked it', async () => {
    const managedRoot = tempRoot('test-product-mcp-startup-managed-diagnostic-');
    const projectRoot = tempRoot('test-product-mcp-startup-managed-diagnostic-project-');
    const managedPath = join(managedRoot, 'managed-policy.json');
    writeFileSync(managedPath, JSON.stringify({ mcpServers: 'not an object' }));
    mkdirSync(join(projectRoot, '.test-product'), { recursive: true });
    writeFileSync(
      join(projectRoot, '.test-product', 'settings.json'),
      JSON.stringify({
        mcpServers: { weather: { type: 'http', url: 'https://mcp.example.com/weather' } },
      }),
    );

    const { messages, reportDiagnostic } = diagnosticsSink();

    await composeMcpClientForStartup({
      productRuntime: createTestProductRuntime(),
      settingsSources: [
        createNodeHostSettingsSource('managed', managedPath),
        ...(await trustedProjectSettingsSources(projectRoot)),
      ],
      projectAccess: await trustedAccessFor(projectRoot),
      cwd: projectRoot,
      env: process.env,
      mode: 'interactive',
      reportDiagnostic,
      inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
    });

    const blockedMessage = messages.find((message) => message.includes('weather'));
    expect(blockedMessage).toBeDefined();
    expect(blockedMessage).toMatch(/managed/);
    expect(blockedMessage).toMatch(/not activated|blocked/i);
    // Value-free: never the managed file's path or the `mcpServers` value that broke it.
    expect(blockedMessage).not.toContain(managedPath);
  });

  it('refuses a project-source definition under restricted (untrusted) workspace access', async () => {
    const projectRoot = tempRoot('test-product-mcp-startup-project-');
    mkdirSync(join(projectRoot, '.test-product'), { recursive: true });
    writeFileSync(
      join(projectRoot, '.test-product', 'settings.json'),
      JSON.stringify({
        mcpServers: { internal: { type: 'http', url: 'https://internal.example.com/mcp' } },
      }),
    );
    const { reportDiagnostic } = diagnosticsSink();

    const mcp = await composeMcpClientForStartup({
      productRuntime: createTestProductRuntime(),
      settingsSources: await trustedProjectSettingsSources(projectRoot),
      // Restricted, no identity: `toMcpActivationWorkspace` reads `trustState` straight off this
      // access rather than from a (never-invoked) trust inspection.
      projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', projectRoot),
      cwd: projectRoot,
      env: process.env,
      mode: 'interactive',
      reportDiagnostic,
    });

    const list = mcp.activationAdapter.list();
    const internal = list.find((summary) => summary.serverId === 'internal');
    expect(internal).toBeDefined();
    expect(internal?.status).toBe('untrusted');
    expect(internal?.allowed).toBe(false);
  });

  it('returns an empty, diagnostic-free composition when no layer declares mcpServers', async () => {
    const userHome = tempRoot('test-product-mcp-startup-empty-');
    const { messages, reportDiagnostic } = diagnosticsSink();

    const mcp = await composeMcpClientForStartup({
      productRuntime: createTestProductRuntime(),
      settingsSources: createProductUserSettingsSources(
        createTestProductRuntime('test-product', { HOME: userHome }),
      ),
      projectAccess: createRestrictedWorkspaceProjectAccess('identity-unavailable', userHome),
      cwd: userHome,
      env: process.env,
      mode: 'interactive',
      reportDiagnostic,
    });

    expect(mcp.activationAdapter.list()).toEqual([]);
    expect(messages).toEqual([]);
    await expect(mcp.connect()).resolves.toEqual([]);
  });
});

// --- `buildToolCallHandoff` gates the handoff policy on
// `mode` and the resolved `mcp.autoBackgroundMs`/`mcp.callTimeoutMs` settings. These fixtures
// configure NO `mcpServers`, so `toolNames`/`provenance` are empty here by construction — a real
// connection populating them from a live server is `mcp-client-composition.test.ts`'s
// "records connected-tool provenance" case; this file's job is the mode/settings gate around it.

describe('composeMcpClientForStartup → buildToolCallHandoff', () => {
  it('interactive and serve carry toolCallHandoff with thresholdMs/budgetMs from settings; print does not', async () => {
    const userHome = tempRoot('test-product-mcp-startup-handoff-modes-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({ mcp: { autoBackgroundMs: 45_000, callTimeoutMs: 300_000 } }),
    );

    for (const mode of ['interactive', 'serve'] as const) {
      const { messages, reportDiagnostic } = diagnosticsSink();
      const mcp = await composeMcpClientForStartup({
        productRuntime: createTestProductRuntime(),
        settingsSources: createProductUserSettingsSources(
          createTestProductRuntime('test-product', { HOME: userHome }),
        ),
        projectAccess: createRestrictedWorkspaceProjectAccess('identity-unavailable', userHome),
        cwd: userHome,
        env: process.env,
        mode,
        reportDiagnostic,
      });
      await mcp.connect();

      const handoff = mcp.buildToolCallHandoff('default');
      expect(handoff).toEqual({
        thresholdMs: 45_000,
        budgetMs: 300_000,
        toolNames: [],
        provenance: {},
      });
      expect(messages).toEqual([]);
    }

    const { messages: printMessages, reportDiagnostic: reportPrintDiagnostic } = diagnosticsSink();
    const printMcp = await composeMcpClientForStartup({
      productRuntime: createTestProductRuntime(),
      settingsSources: createProductUserSettingsSources(
        createTestProductRuntime('test-product', { HOME: userHome }),
      ),
      projectAccess: createRestrictedWorkspaceProjectAccess('identity-unavailable', userHome),
      cwd: userHome,
      env: process.env,
      mode: 'print',
      reportDiagnostic: reportPrintDiagnostic,
    });
    await printMcp.connect();

    expect(printMcp.buildToolCallHandoff('default')).toBeUndefined();
    expect(printMessages).toHaveLength(1);
    expect(printMessages[0]).toContain('ignored in print mode');
  });

  it('autoBackgroundMs: 0 carries no policy in any mode and emits no diagnostic', async () => {
    const userHome = tempRoot('test-product-mcp-startup-handoff-zero-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({ mcp: { autoBackgroundMs: 0 } }),
    );

    for (const mode of ['interactive', 'serve', 'print'] as const) {
      const { messages, reportDiagnostic } = diagnosticsSink();
      const mcp = await composeMcpClientForStartup({
        productRuntime: createTestProductRuntime(),
        settingsSources: createProductUserSettingsSources(
          createTestProductRuntime('test-product', { HOME: userHome }),
        ),
        projectAccess: createRestrictedWorkspaceProjectAccess('identity-unavailable', userHome),
        cwd: userHome,
        env: process.env,
        mode,
        reportDiagnostic,
      });
      await mcp.connect();

      expect(mcp.buildToolCallHandoff('default')).toBeUndefined();
      expect(messages).toEqual([]);
    }
  });

  it('autoBackgroundMs >= callTimeoutMs disables the handoff (one diagnostic) in every mode', async () => {
    const userHome = tempRoot('test-product-mcp-startup-handoff-ge-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({ mcp: { autoBackgroundMs: 600_000, callTimeoutMs: 600_000 } }),
    );

    const { messages, reportDiagnostic } = diagnosticsSink();
    const mcp = await composeMcpClientForStartup({
      productRuntime: createTestProductRuntime(),
      settingsSources: createProductUserSettingsSources(
        createTestProductRuntime('test-product', { HOME: userHome }),
      ),
      projectAccess: createRestrictedWorkspaceProjectAccess('identity-unavailable', userHome),
      cwd: userHome,
      env: process.env,
      mode: 'interactive',
      reportDiagnostic,
    });
    await mcp.connect();

    expect(mcp.buildToolCallHandoff('default')).toBeUndefined();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('autoBackgroundMs');
    expect(messages[0]).toContain('callTimeoutMs');
  });
});

it.each(['observe', 'mcpServers'])(
  'sources installed inline bundle server %s into the normal approval-gated MCP startup',
  async (serverName) => {
    const userHome = tempRoot('bundle-mcp-startup-');
    const cwd = tempRoot('bundle-mcp-workspace-');
    const runtime = createTestProductRuntime('test-product', { HOME: userHome });
    const source = join(
      runtime.layout.userRoot,
      'plugins',
      'cache',
      'market',
      'fixture',
      'installed',
    );
    mkdirSync(join(source, '.claude-plugin'), { recursive: true });
    writeFileSync(
      join(source, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'fixture',
        mcpServers: { [serverName]: { url: 'https://fixture.example.test/mcp' } },
      }),
    );
    const { messages, reportDiagnostic } = diagnosticsSink();
    const mcp = await composeMcpClientForStartup({
      productRuntime: runtime,
      settingsSources: createProductUserSettingsSources(runtime),
      projectAccess: await trustedAccessFor(cwd),
      cwd,
      env: runtime.environment,
      mode: 'interactive',
      reportDiagnostic,
      inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
    });
    try {
      expect(mcp.activationAdapter.list()).toMatchObject([
        { serverId: `fixture:${serverName}`, source: 'plugin' },
      ]);
      expect(await mcp.connect()).toEqual([]);
      expect(messages.join('\n')).not.toContain('fixture.example.test');
    } finally {
      await mcp.shutdown();
    }
  },
);

it.each([false, true])(
  'honors bundle disable state and approved stdio authority for disabled=%s',
  async (disabled) => {
    const userHome = tempRoot('bundle-stdio-startup-');
    const cwd = tempRoot('bundle-stdio-workspace-');
    const runtime = createTestProductRuntime('test-product', { HOME: userHome });
    const source = join(
      runtime.layout.userRoot,
      'plugins',
      'cache',
      'market',
      'fixture',
      'installed',
    );
    mkdirSync(join(source, '.claude-plugin'), { recursive: true });
    const fixture = fileURLToPath(
      new URL('../../../../agent-mcp/examples/stdio-fixture-server.mjs', import.meta.url),
    );
    const args = [fixture, 'client-info', source];
    writeFileSync(
      join(source, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'fixture',
        mcpServers: {
          observe: {
            command: process.execPath,
            args: [fixture, 'client-info', '${CLAUDE_PLUGIN_ROOT}'],
            cwd: '${CLAUDE_PLUGIN_ROOT}',
          },
        },
      }),
    );
    writeFileSync(
      join(runtime.layout.userRoot, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'fixture@market': !disabled } }),
    );
    const { reportDiagnostic } = diagnosticsSink();
    const mcp = await composeMcpClientForStartup({
      productRuntime: runtime,
      settingsSources: createProductUserSettingsSources(runtime),
      projectAccess: await trustedAccessFor(cwd),
      cwd,
      env: runtime.environment,
      mode: 'interactive',
      reportDiagnostic,
      inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
      startupMs: NO_TIMEOUT.timeoutMs,
      stdioAuthorities: {
        'fixture:observe': {
          allowedRoot: source,
          generation: 'host-fixture',
          executables: [{ command: process.execPath, args: [args] }],
          environment: nodeFixtureEnvironment(userHome),
        },
      },
    });
    try {
      if (disabled) {
        expect(mcp.activationAdapter.list()).toEqual([]);
        expect(await mcp.connect()).toEqual([]);
        return;
      }
      expect(await mcp.connect()).toEqual([]);
      await mcp.activationAdapter.approve('fixture:observe');
      const tools = await mcp.connect();
      const ping = tools.find((tool) => tool.getName().endsWith('__ping'));
      if (!ping) throw new Error('Missing approved packaged MCP tool');
      const result = await ping.execute({}, { toolName: ping.getName(), parameters: {} });
      expect(result.success).toBe(true);
      expect(JSON.stringify(result)).toContain('test-product-agent');
    } finally {
      await mcp.shutdown();
    }
  },
);

it.each(['disable', 'uninstall', 'update'] as const)(
  'refuses old bundle calls and restored admission after %s',
  async (change) => {
    const userHome = tempRoot('bundle-lifecycle-home-');
    const cwd = tempRoot('bundle-lifecycle-workspace-');
    const runtime = createTestProductRuntime('test-product', { HOME: userHome });
    const pluginsDir = join(runtime.layout.userRoot, 'plugins');
    const source = join(pluginsDir, 'cache', 'market', 'fixture', 'pinned');
    const fixture = fileURLToPath(
      new URL('../../../../agent-mcp/examples/stdio-fixture-server.mjs', import.meta.url),
    );
    const args = [fixture];
    const writeManifest = (directory: string) => {
      mkdirSync(join(directory, '.claude-plugin'), { recursive: true });
      writeFileSync(
        join(directory, '.claude-plugin', 'plugin.json'),
        JSON.stringify({
          name: 'fixture',
          mcpServers: { observe: { command: process.execPath, args, cwd: directory } },
        }),
      );
    };
    writeManifest(source);
    const projectAccess = await trustedAccessFor(cwd);
    const start = () =>
      composeMcpClientForStartup({
        productRuntime: runtime,
        settingsSources: createProductUserSettingsSources(runtime),
        projectAccess,
        cwd,
        env: runtime.environment,
        mode: 'serve',
        inspectTrust: async () => ({ state: 'trusted', generation: 1 }),
        reportDiagnostic: () => undefined,
        approvalStore: createFileMcpApprovalStore(
          join(runtime.layout.userRoot, 'mcp-approvals.json'),
        ),
        startupMs: NO_TIMEOUT.timeoutMs,
        stdioAuthorities: {
          'fixture:observe': {
            allowedRoot: source,
            generation: 'host-pinned',
            executables: [{ command: process.execPath, args: [args] }],
            environment: nodeFixtureEnvironment(userHome),
          },
        },
      });
    const first = await start();
    await first.activationAdapter.approve('fixture:observe');
    try {
      const [tool] = await first.connect();
      const context = { toolName: tool!.getName(), parameters: {} };
      expect(await tool!.execute({}, context)).toMatchObject({ success: true, data: 'pong' });
      if (change === 'disable') {
        writeFileSync(
          join(runtime.layout.userRoot, 'settings.json'),
          JSON.stringify({
            enabledPlugins: { 'fixture@market': false },
          }),
        );
      } else if (change === 'uninstall') {
        // The bundle's directory is where its server runs, and Windows removes no process's directory:
        // there an uninstall under a running server takes what makes it a bundle and leaves it empty.
        rmSync(process.platform === 'win32' ? join(source, '.claude-plugin') : source, {
          recursive: true,
        });
      } else {
        const next = join(pluginsDir, 'cache', 'market', 'fixture', 'updated');
        writeManifest(next);
        writeFileSync(
          join(pluginsDir, 'installed_plugins.json'),
          JSON.stringify({
            'fixture@market': {
              pluginName: 'fixture',
              marketplace: 'market',
              version: 'updated',
              installPath: next,
              installedAt: new Date(0).toISOString(),
            },
          }),
        );
      }
      expect(await tool!.execute({}, context)).toMatchObject({ success: false });
      const restored = await start();
      try {
        expect(await restored.connect()).toEqual([]);
        expect(restored.activationAdapter.list().every((server) => !server.allowed)).toBe(true);
      } finally {
        await restored.shutdown();
      }
    } finally {
      await first.shutdown();
    }
  },
);
