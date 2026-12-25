import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

import { afterEach, expect, it, vi } from 'vitest';

import { TEST_BROKER_TIMEOUT_MS, startTestWorkspaceRootBroker } from '../testing.js';
import { requestWorkspaceRootBroker } from './helpers/patient-broker.js';
import { workspaceRootBrokerEndpoint } from '../workspace-root-broker-process.js';
import { SecureWorkspaceRootFence } from '../workspace-root-fence.js';
import { fixtureBrokerLauncher, testProductState } from './helpers/fixture-broker.js';

const LIMIT = { timeoutMs: TEST_BROKER_TIMEOUT_MS };

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A home and a live broker for its product state; whatever was made when a step fails goes too. */
async function brokeredHome(prefix: string) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const sharedDirectory = mkdtempSync('/tmp/wrf-');
  cleanups.push(() => rmSync(sharedDirectory, { recursive: true, force: true }));
  const { userRoot, historyFile } = testProductState(home);
  const broker = await startTestWorkspaceRootBroker(
    { userRoot, historyFile, sharedDirectory },
    fixtureBrokerLauncher,
  );
  cleanups.push(() => broker.close());
  return { home, endpoint: workspaceRootBrokerEndpoint(userRoot, sharedDirectory) };
}

// The fence belongs to secure conversations, which the product refuses on every other platform.
it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('refuses a replacement at the same workspace path', async () => {
  const { home, endpoint } = await brokeredHome('secure-root-fence-');
  const root = join(home, 'workspace');
  mkdirSync(root);
  const asked = vi.spyOn(Worker.prototype, 'postMessage').mock.calls;
  const fence = new SecureWorkspaceRootFence(root, endpoint, false, undefined, LIMIT);
  try {
    expect(fence.proof().tag).toMatch(/^\d+:\d+$/u);
    // The broker may be silent for as long as the fence was told, on every request.
    expect(asked).toEqual([[expect.objectContaining(LIMIT)], [expect.objectContaining(LIMIT)]]);
    mkdirSync(join(root, '.git'));
    rmSync(join(root, '.git'), { recursive: true });
    expect(() => fence.assertCurrent()).not.toThrow();
    renameSync(root, join(home, 'old-workspace'));
    mkdirSync(root);
    expect(() => fence.assertCurrent()).toThrow();
  } finally {
    fence.close();
  }
});

// The broker holds a Restricted choice only on the platforms that can keep the folder open.
it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('binds a native Restricted choice to the displayed folder through a replacement', async () => {
  const { home, endpoint } = await brokeredHome('restricted-root-fence-');
  const root = join(home, 'workspace');
  mkdirSync(root);
  const prepared = await requestWorkspaceRootBroker(endpoint, { op: 'prepare', root });
  if (prepared.status !== 'prepared') throw new Error('Preparation failed.');
  renameSync(root, join(home, 'old-workspace'));
  mkdirSync(root);
  expect((await requestWorkspaceRootBroker(endpoint, {
    op: 'retainRestricted', root, candidate: prepared.candidate,
  })).status).toBe('refused');
  const replacement = await requestWorkspaceRootBroker(endpoint, { op: 'prepare', root });
  if (replacement.status !== 'prepared') throw new Error('Replacement preparation failed.');
  const retained = await requestWorkspaceRootBroker(endpoint, {
    op: 'retainRestricted', root, candidate: replacement.candidate,
  });
  if (retained.status !== 'restricted-held') throw new Error('Retention failed.');
  const fence = new SecureWorkspaceRootFence(root, endpoint, false, retained.hold, LIMIT);
  try {
    renameSync(root, join(home, 'second-workspace'));
    mkdirSync(root);
    expect(() => fence.assertCurrent()).toThrow();
    expect((await requestWorkspaceRootBroker(endpoint, {
      op: 'assertRestricted', root, hold: retained.hold,
    })).status).toBe('refused');
  } finally { fence.close(); }
});
