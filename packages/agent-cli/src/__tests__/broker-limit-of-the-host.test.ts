/**
 * How long the workspace-root broker may stay silent is the host's to say, once, for its whole process.
 * Every request this package makes of the broker outside a served runtime is asked for here with a
 * limit of the host's own; `serve-secure-runtime.test.ts` holds the served runtime to the same.
 */
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';

import { WorkspaceTrustService } from '@robota-sdk/agent-framework';
import { createNodeWorkspaceProjectFiles } from '@robota-sdk/agent-framework/node';
import {
  BrokeredWorkspaceTrustService,
  approvePreparedCandidate,
  ensureWorkspaceRootBroker,
  requestWorkspaceRootBroker,
} from '@robota-sdk/agent-local-host';
import { embeddedProductIdentity } from '@robota-sdk/product-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDesktopCliController } from '../desktop-host.js';
import { applyLaunchInvocation } from '../launch-intent/open-invocation-host.js';
import { deriveCliRuntimeContext } from '../product/runtime-context.js';
import { overrideProductSecureMode } from '../product/session-sealing.js';
import { runDaemonAttachCommand } from '../session-inventory/daemon-attach-command.js';
import { openSecureAttach } from '../session-inventory/secure-attach-client.js';
import { runSessionAttachCommand } from '../session-inventory/session-attach-command.js';
import { runSessionViewCommand } from '../session-inventory/session-view-command.js';
import { composeMcpClientForStartup } from '../startup/mcp-startup.js';
import { resolveCliRuntimeContext } from '../startup/product-bootstrap.js';
import { createBrokeredWorkspaceTrust } from '../startup/workspace-root-broker-composition.js';
import { createTestProductRuntime } from './helpers/product-runtime.js';
import { makeCanonicalTempDir } from './helpers/temporary-directory.js';

import type { IOwnerHandover } from '@robota-sdk/agent-keyring';
import type { ICliRuntimeContext } from '../product/runtime-context.js';

const LIMIT = 47_000;
const ID = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
const GENERATION = 'Gq3vK8mP2xR9tY5wZ1aB4c';

// No broker runs here: what is asked of one, and with which limit, is all that is recorded.
vi.mock('@robota-sdk/agent-local-host', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-local-host')>()),
  approvePreparedCandidate: vi.fn(async () => false),
  ensureWorkspaceRootBroker: vi.fn(async () => 'broker'),
  requestWorkspaceRootBroker: vi.fn(async () => ({ status: 'untrusted', generation: 0 })),
  proveWorkspaceDaemon: async () => ({ id: ID, generation: GENERATION }),
}));
vi.mock('../session-inventory/secure-attach-client.js', () => ({
  openSecureAttach: vi.fn(async () => {
    throw new Error('The attach is only recorded.');
  }),
}));
vi.mock('../session-inventory/supervised-session-control.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../session-inventory/supervised-session-control.js')>()),
  listSupervisedSessions: async () => [
    { id: ID, liveness: 'alive', control: 'available', generation: GENERATION, cwd: process.cwd() },
  ],
}));

const handover = { dispose: () => undefined } as unknown as IOwnerHandover;
let runtime: ICliRuntimeContext;
const roots: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  runtime = resolveCliRuntimeContext({
    productRuntime: createTestProductRuntime(),
    brokerTimeoutMs: LIMIT,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const root = makeCanonicalTempDir('broker-limit-');
  roots.push(root);
  return root;
}

const brokerLimits = (): unknown[] =>
  vi.mocked(ensureWorkspaceRootBroker).mock.calls.map(([start]) => start.requestTimeoutMs);
const requestLimits = (): unknown[] =>
  vi.mocked(requestWorkspaceRootBroker).mock.calls.map(([, , , options]) => options?.timeoutMs);

describe('the context of a host', () => {
  it('has no limit unless the host gives one, and keeps the one it was given', () => {
    const { brokerTimeoutMs: _limit, ...plain } = createTestProductRuntime();
    expect(resolveCliRuntimeContext({ productRuntime: plain }).brokerTimeoutMs).toBeUndefined();
    expect(runtime.brokerTimeoutMs).toBe(LIMIT);
    expect(runtime.forwardedEnvironment).toBeUndefined();
    expect(resolveCliRuntimeContext({ productRuntime: runtime })).toBe(runtime);
  });

  it('keeps it in a context derived from it', () => {
    const derived = deriveCliRuntimeContext(runtime, { conversationMode: 'secure' });
    expect(derived.conversationMode).toBe('secure');
    expect(derived.brokerTimeoutMs).toBe(LIMIT);
  });
});

it.each<[string, () => Promise<number>]>([
  [
    '--attach',
    () =>
      runDaemonAttachCommand(['--attach'], {
        productRuntime: runtime,
        cwd: process.cwd(),
        isTTY: true,
        render: async () => 'user',
        openSecureOwner: async () => handover,
      }),
  ],
  [
    'session attach',
    () =>
      runSessionAttachCommand([ID], {
        productRuntime: runtime,
        isTTY: true,
        render: async () => 'user',
        openSecureOwner: async () => handover,
      }),
  ],
  [
    'session view',
    () => {
      let shown = 0;
      return runSessionViewCommand([], {
        productRuntime: runtime,
        isTTY: true,
        settings: {},
        render: async () =>
          shown++ === 0
            ? {
                kind: 'attach',
                id: ID,
                generation: GENERATION,
                mode: 'drive',
                groupByDirectory: false,
              }
            : undefined,
        renderAttached: async () => 'user',
        openSecureOwner: async () => handover,
      });
    },
  ],
])('%s gives it to the broker it looks for and to the secure attach', async (_command, run) => {
  overrideProductSecureMode(runtime, true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

  await run();

  expect(brokerLimits()).toEqual([LIMIT]);
  expect(openSecureAttach).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ brokerEndpoint: 'broker', brokerTimeoutMs: LIMIT }),
  );
});

it('gives it to the trust service, for the broker it looks for and for what it asks', async () => {
  const create = vi.spyOn(BrokeredWorkspaceTrustService, 'create');

  (await createBrokeredWorkspaceTrust(runtime)).close();

  expect(create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ requestTimeoutMs: LIMIT }),
  );
  expect(brokerLimits()).toEqual([LIMIT]);
});

it('gives it to the trust an MCP start asks for', async () => {
  const cwd = temporaryDirectory();
  const identity = { repositoryKey: `fixture:${cwd}`, displayPath: cwd, worktreeRoot: cwd };
  const untrusted = async () => ({ state: 'untrusted' as const, generation: 0 });
  const projectAccess = await new WorkspaceTrustService({
    projectFiles: createNodeWorkspaceProjectFiles(),
    identityResolver: { resolve: () => identity },
    store: { inspect: untrusted, grant: untrusted, revoke: untrusted },
  }).inspect(cwd);

  await composeMcpClientForStartup({
    productRuntime: runtime,
    settingsSources: [],
    projectAccess,
    cwd,
    env: {},
    mode: 'serve',
    reportDiagnostic: () => undefined,
  });

  expect(requestLimits()).toEqual([LIMIT]);
});

it('gives it to the trust a launch link asks for', async () => {
  const cwd = temporaryDirectory();
  execFileSync('git', ['init', '--quiet', cwd]);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const { argv, exitCode } = process;
  process.argv = [
    'node',
    'test-product',
    'open',
    `test-product://open?v=1&cwd=${encodeURIComponent(cwd)}`,
  ];
  try {
    expect(await applyLaunchInvocation(runtime)).toEqual({ kind: 'refused' });
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
  }

  expect(requestLimits()).toEqual([LIMIT]);
});

it('gives it to the approval a desktop window asks for', async () => {
  const controller = createDesktopCliController({
    artifact: { identity: embeddedProductIdentity(runtime.config), version: '1.2.3' },
    environment: runtime.environment,
    brokerTimeoutMs: LIMIT,
    chooseTrust: async () => 'trust',
    execute: async () => ({
      exitCode: 0,
      stdout:
        '{"askable":true,"workspace":"/work","folder":"/work","loads":[],"candidate":"prepared"}',
      stderr: '',
    }),
  });

  expect(await controller.start()).toEqual({ ok: false, detail: 'Workspace trust grant failed.' });
  expect(approvePreparedCandidate).toHaveBeenCalledExactlyOnceWith(
    runtime.layout.userRoot,
    '/work',
    'prepared',
    { timeoutMs: LIMIT },
  );
});
