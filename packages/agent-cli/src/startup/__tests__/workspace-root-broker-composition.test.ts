import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import {
  BrokeredWorkspaceTrustService,
  ensureWorkspaceRootBroker,
  prepareRestrictedRoot,
} from '@robota-sdk/agent-local-host';
import { TEST_BROKER_TIMEOUT_MS } from '@robota-sdk/agent-local-host/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stopTestWorkspaceBroker } from '../../__tests__/helpers/approve-test-workspace.js';
import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { makeCanonicalTempDir } from '../../__tests__/helpers/temporary-directory.js';
import { openTestTrust, startTestRuntimeBroker } from '../../__tests__/helpers/test-workspace-root-broker.js';
import { staleBrokerMessage } from '../workspace-root-broker-composition.js';
import { productProviderDefinitions } from '../../product/provider-definitions.js';
import { runWorkspaceTrustCommand } from '../workspace-trust-command.js';

// The real function, with what the composition gave it on record.
vi.mock('@robota-sdk/agent-local-host', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@robota-sdk/agent-local-host')>();
  return { ...actual, ensureWorkspaceRootBroker: vi.fn(actual.ensureWorkspaceRootBroker) };
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('the CLI runs its own binary as the workspace-root broker', () => {
  it('starts the broker for a fresh non-Git Restricted desktop choice', async () => {
    const parent = makeCanonicalTempDir('brokered-restricted-');
    const home = join(parent, 'home');
    const root = join(parent, 'plain');
    mkdirSync(home);
    mkdirSync(root);
    const runtime = createTestProductRuntime('test-product', { HOME: home });
    const output: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      output.push(String(chunk));
      return true;
    }) as never);
    // The product bounds a start with a timer. Held here, the start ends with the broker's answer or
    // its exit, however slow the machine is.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      expect(
        await runWorkspaceTrustCommand(
          ['status', '--json'],
          root,
          runtime,
          productProviderDefinitions(),
        ),
      ).toBe(0);
      expect(JSON.parse(output.join(''))).toMatchObject({
        state: 'identity-unavailable',
        workspace: root,
      });
      expect(await prepareRestrictedRoot(runtime.layout.userRoot, root)).toMatch(/^[0-9a-f]{8}-/u);
    } finally {
      vi.useRealTimers();
      write.mockRestore();
      await stopTestWorkspaceBroker(runtime);
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('refuses a desktop-approved candidate answered with --yes and leaves the root untrusted', async () => {
    const parent = makeCanonicalTempDir('brokered-cli-trust-');
    const home = join(parent, 'home');
    const root = join(parent, 'root');
    mkdirSync(home);
    mkdirSync(root);
    execFileSync('git', ['init', '--quiet', root]);
    const runtime = createTestProductRuntime('test-product', { HOME: home });
    cleanups.push(async () => rmSync(parent, { recursive: true, force: true }));
    const broker = await startTestRuntimeBroker(runtime);
    cleanups.push(() => broker.close());
    const service = await openTestTrust(runtime);
    cleanups.push(async () => service.close());

    expect(await service.inspect(root)).toMatchObject({
      status: 'restricted',
      trustState: 'untrusted',
    });
    const candidate = await service.prepare(root);
    expect(
      await runWorkspaceTrustCommand(
        ['--yes', '--desktop-approved-candidate', candidate],
        root,
        runtime,
        productProviderDefinitions(),
      ),
    ).toBe(1);
    expect(await service.inspect(root)).toMatchObject({
      status: 'restricted',
      trustState: 'untrusted',
    });
  });
});

describe('the trust service of the CLI', () => {
  it('lets the broker be silent for as long as its caller says, when it looks for one and after', async () => {
    const home = makeCanonicalTempDir('brokered-cli-limit-');
    cleanups.push(async () => rmSync(home, { recursive: true, force: true }));
    const runtime = createTestProductRuntime('test-product', { HOME: home });
    const broker = await startTestRuntimeBroker(runtime);
    cleanups.push(() => broker.close());
    const create = vi.spyOn(BrokeredWorkspaceTrustService, 'create');
    vi.mocked(ensureWorkspaceRootBroker).mockClear();

    (await openTestTrust(runtime)).close();

    const limit = expect.objectContaining({ requestTimeoutMs: TEST_BROKER_TIMEOUT_MS });
    expect(create).toHaveBeenCalledExactlyOnceWith(limit);
    expect(ensureWorkspaceRootBroker).toHaveBeenCalledExactlyOnceWith(limit, expect.any(Function));
  });
});

describe('the restart advice for a broker an older CLI started', () => {
  it('names the CLI, the operation and the process to end', () => {
    expect(staleBrokerMessage('remove directories')).toMatch(
      /^The running workspace-root broker is older than this CLI and cannot remove directories\. Restart the workspace-root broker: end its process \(started with --internal-root-broker\)/u,
    );
    expect(staleBrokerMessage('append without creating')).toMatch(
      /cannot append without creating\. Restart the workspace-root broker/u,
    );
  });
});
