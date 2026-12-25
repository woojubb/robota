import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { serializeKeyring } from '@robota-sdk/agent-keyring';
import {
  openNativeSecureOwner,
  readProductConversationMode,
  stopSupervisedSession,
  workspaceRootBrokerEndpoint,
  writeProductConversationMode,
} from '@robota-sdk/agent-local-host';
import { TEST_BROKER_TIMEOUT_MS } from '@robota-sdk/agent-local-host/testing';
import { afterEach, expect, it } from 'vitest';

import { createTestBinaryEnvironment, createTestProductRuntime } from './helpers/product-runtime.js';
import { noStartDeadline } from './helpers/start-deadline.js';
import { resolveDesktopSecureLayout } from '../desktop-secure-layout.js';
import { FIXTURE_PASSPHRASE, fixtureKeyring } from '../secure/__tests__/helpers.js';
import { resolveSupervisedDirectory } from '../session-inventory/supervised-session-control.js';
import { askTestBroker, startTestRuntimeBroker } from './helpers/test-workspace-root-broker.js';

import type { ITestBrokerProcess } from '@robota-sdk/agent-local-host/testing';

const roots: string[] = [];
const brokers: ITestBrokerProcess[] = [];
afterEach(async () => {
  for (const broker of brokers.splice(0)) await broker.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Secure conversations are unavailable on Windows: the runtime behind the session refuses to start there.
it.skipIf(process.platform === 'win32').each([
  { nestedGit: false, revokeBeforeLock: false },
  { nestedGit: true, revokeBeforeLock: false },
  { nestedGit: true, revokeBeforeLock: true },
])('keeps a certified desktop session and globally locks after detach (%j)', async ({ nestedGit, revokeBeforeLock }) => {
  const workspaceRoot = realpathSync(mkdtempSync(join(realpathSync('/tmp'), 'desktop-owner-')));
  roots.push(workspaceRoot);
  if (nestedGit) execFileSync('git', ['init', '--quiet', workspaceRoot]);
  const workspace = nestedGit ? join(workspaceRoot, 'nested') : workspaceRoot;
  if (nestedGit) mkdirSync(workspace);
  const environment = createTestBinaryEnvironment(workspaceRoot, { PRODUCT_TELEMETRY_ENABLED: '0' });
  const runtime = createTestProductRuntime('test-product', environment);
  mkdirSync(dirname(runtime.layout.userPaths.keyring), { recursive: true, mode: 0o700 });
  const { keyring } = await fixtureKeyring();
  writeFileSync(runtime.layout.userPaths.keyring, serializeKeyring(keyring), { mode: 0o600 });
  expect(readProductConversationMode(runtime.layout.userRoot)).toBe('plain');
  writeProductConversationMode(runtime.layout.userRoot, 'plain', 'secure');
  expect(readProductConversationMode(runtime.layout.userRoot)).toBe('secure');
  const endpoint = workspaceRootBrokerEndpoint(runtime.layout.userRoot);
  brokers.push(await startTestRuntimeBroker(runtime));
  const prepared = await askTestBroker(endpoint, { op: 'prepare', root: workspaceRoot });
  if (prepared.status !== 'prepared') throw new Error('Restricted test folder preparation failed.');
  const retained = await askTestBroker(endpoint, { op: 'retainRestricted', root: workspaceRoot, candidate: prepared.candidate });
  if (retained.status !== 'restricted-held') throw new Error('Restricted test folder hold failed.');

  const fixture = fileURLToPath(new URL('../testing/secure-runtime-entry.ts', import.meta.url));
  const launchCommand = {
    executable: process.execPath,
    args: ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href, '--conditions=product-source', fixture],
  };
  const layout = resolveDesktopSecureLayout({ config: runtime.config, environment: runtime.environment });
  const options = {
    ...layout,
    broker: { ...layout.broker, requestTimeoutMs: TEST_BROKER_TIMEOUT_MS },
    workspace,
    restricted: true,
    restrictedHold: retained.hold,
    signal: new AbortController().signal,
    // A link opened inside these calls still has ten seconds to be admitted. That limit goes with the next
    // release of the transport the host package pins, whose opening takes a `timeoutMs`;
    // `openRegisteredOwnerLink` and `openRegisteredSpawnerLink` must pass this deadline on then, and
    // `serve-mode.ts` must take a limit for the runtime's side of the handshake.
    deadline: noStartDeadline(),
    environment,
    command: { executable: launchCommand.executable, execArgs: [], entryArgs: launchCommand.args },
  };
  await expect(openNativeSecureOwner({ ...options, secret: { type: 'passphrase', value: 'wrong credential' } })).rejects.toThrow();
  const owner = await openNativeSecureOwner({ ...options, secret: { type: 'passphrase', value: FIXTURE_PASSPHRASE } });
  try {
    expect(owner.link.standing).toBe('owner');
    expect(owner.link.binding).toEqual(owner.selected);
    await expect(owner.link.control({ command: 'status', fields: {} })).resolves.toMatchObject({
      status: 'running', daemon: true, cwd: workspace, restricted: true,
    });
    await owner.link.unlock();
    expect((await owner.link.control({ command: 'attach', fields: { mode: 'drive' } })).status).toBe('attached');
    const reused = await openNativeSecureOwner({ ...options, secret: { type: 'passphrase', value: FIXTURE_PASSPHRASE } });
    expect(reused.selected).toEqual(owner.selected);
    expect(reused.grantNeeded).toBe(false);
    expect((await reused.link.control({ command: 'attach', fields: { mode: 'observe' } })).status).toBe('attached');
    expect(await owner.link.control({ command: 'owner-detach', fields: {} })).toEqual({ status: 'detached' });
    if (revokeBeforeLock) {
      expect((await askTestBroker(endpoint, { op: 'revoke', root: workspaceRoot })).status).toBe('revoked');
    }
    const lockReported = new Promise<void>((resolve) => {
      reused.link.onCustody((state) => {
        if (!state.unlocked) resolve();
      });
    });
    await owner.link.lock('screen-lock');
    if (reused.link.custody.unlocked) {
      await Promise.race([
        lockReported,
        reused.link.closed.then(() => {
          throw new Error('The second link closed without reporting the lock.');
        }),
      ]);
    }
    expect(reused.link.custody.unlocked).toBe(false);
    owner.link.close();
    await reused.link.closed;
    reused.release();
    if (!revokeBeforeLock) {
      const recovered = await openNativeSecureOwner({ ...options, secret: { type: 'passphrase', value: FIXTURE_PASSPHRASE } });
      // Still the one runtime this test started: stopping it below ends every writer of the state.
      expect(recovered.selected).toEqual(owner.selected);
      expect(recovered.grantNeeded).toBe(true);
      expect(recovered.link.custody.unlocked).toBe(false);
      recovered.link.close();
      recovered.release();
    }
  } finally {
    owner.link.close();
    owner.release();
    await stopSupervisedSession(owner.selected.runtimeId, resolveSupervisedDirectory(runtime), owner.selected.generation, { deadline: noStartDeadline() });
  }
});
