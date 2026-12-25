// @runs-on darwin (and Linux): process start, pipes and ownership differ by platform.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createKeyring, openOwnerHandover, serializeKeyring } from '@robota-sdk/agent-keyring';
import { deadlineOfCleanup, openRegisteredOwnerLink, stopSupervisedSession, workspaceRootBrokerEndpoint } from '@robota-sdk/agent-local-host';
import { TEST_BROKER_TIMEOUT_MS } from '@robota-sdk/agent-local-host/testing';
import { expect, it, vi } from 'vitest';

import { createTestBinaryEnvironment, createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { noStartDeadline } from '../../__tests__/helpers/start-deadline.js';
import { overrideProductSecureMode } from '../../product/session-sealing.js';
import { FIXTURE_PASSPHRASE, fixtureKeyring } from '../../secure/__tests__/helpers.js';
import { launchCertifiedRuntime } from '../certified-runtime-launch.js';
import { openSecureAttach } from '../secure-attach-client.js';
import { startTestRuntimeBroker } from '../../__tests__/helpers/test-workspace-root-broker.js';
import { runSessionAttachCommand } from '../session-attach-command.js';
import { runSessionViewCommand } from '../session-view-command.js';
import { resolveSupervisedDirectory } from '../supervised-session-control.js';
import * as supervisedControl from '../supervised-session-control.js';

// Secure conversations are unavailable on Windows, so there is no secure runtime to attach to.
// Every link this case opens, itself or through the launch and the attaches, has ten seconds to open, whatever
// the test allows: the `agent-transport` release that `agent-local-host` is pinned to takes no limit. Once the
// pin takes one, `openRegisteredOwnerLink` and `openRegisteredSpawnerLink` must pass it on, `serve-mode.ts`
// must take one for the runtime's side of the handshake, and the test must give its own.
it.skipIf(process.platform === 'win32')('attaches an owner over the verified link and unlocks before detaching', async ({ signal }) => {
  const home = realpathSync(mkdtempSync(join(realpathSync('/tmp'), 'sat-')));
  const env = createTestBinaryEnvironment(home, { PRODUCT_TELEMETRY_ENABLED: '0' });
  const runtime = createTestProductRuntime('test-product', env);
  const brokerEndpoint = workspaceRootBrokerEndpoint(runtime.layout.userRoot);
  const broker = await startTestRuntimeBroker(runtime);
  const root = resolveSupervisedDirectory(runtime);
  const { keyring } = await fixtureKeyring();
  mkdirSync(dirname(runtime.layout.userPaths.keyring), { recursive: true, mode: 0o700 });
  writeFileSync(runtime.layout.userPaths.keyring, serializeKeyring(keyring), { mode: 0o600 });
  const handover = await openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
  let started: { id: string; generation: string } | undefined;
  try {
    started = await launchCertifiedRuntime(home, { productRuntime: runtime, env, root, restricted: true, handover,
      deadline: noStartDeadline(),
      entrypoint: fileURLToPath(new URL('../../testing/secure-runtime-entry.ts', import.meta.url)),
      execArgs: ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href, '--conditions=product-source'] });
    const attach = await openSecureAttach({ ...started, root, deadline: signal, workspace: home, brokerEndpoint, brokerTimeoutMs: TEST_BROKER_TIMEOUT_MS, mode: 'observe', handover });
    expect(attach.driverId).toMatch(/^attach:/u);
    expect(attach.ownerSessions).toBeUndefined();
    let otherLink = await openRegisteredOwnerLink({ ...started, root, handover });
    try {
      expect(otherLink.custody.unlocked).toBe(true);
      const locked = new Promise<void>((resolve, reject) => {
        otherLink.onCustody((state) => { if (!state.unlocked) resolve(); });
        void otherLink.closed.then(() => reject(new Error('The link closed with the runtime still unlocked.')));
      });
      await attach.detach();
      await locked;
      expect(otherLink.custody.unlocked).toBe(false);
      otherLink.close();
      const driver = await openSecureAttach({ ...started, root, deadline: signal, workspace: home, brokerEndpoint, brokerTimeoutMs: TEST_BROKER_TIMEOUT_MS, mode: 'drive', handover });
      otherLink = await openRegisteredOwnerLink({ ...started, root, handover });
      expect(driver.ownerSessions).toBeDefined();
      let toldOfUnlock: () => void = () => {};
      const unlockTold = new Promise<void>((resolve, reject) => {
        toldOfUnlock = resolve;
        driver.onClose(() => reject(new Error('The driver link closed before it told of the unlock.')));
      });
      const driverClosed = new Promise<void>((resolve) => driver.onClose(resolve));
      const invalidated = vi.fn(() => toldOfUnlock());
      const unsubscribe = driver.ownerSessions!.onInvalidate(invalidated);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(invalidated).not.toHaveBeenCalled();
      await otherLink.unlock();
      await unlockTold;
      expect(otherLink.custody.unlocked).toBe(true);
      invalidated.mockClear();
      await otherLink.lock('explicit');
      // A lock retires the driver's own link, and no notice can follow its closure.
      await driverClosed;
      expect(invalidated).toHaveBeenCalled();
      unsubscribe();
      await driver.detach();
    } finally { otherLink.close(); }
    const surfaces: Array<Awaited<ReturnType<typeof openRegisteredOwnerLink>>> = [];
    try {
      for (let index = 0; index < 4; index += 1) {
        const link = await openRegisteredOwnerLink({ ...started, root, handover });
        surfaces.push(link);
        expect((await link.control({ command: 'attach', fields: { mode: 'observe' } })).status).toBe('attached');
      }
      const states: boolean[] = [];
      surfaces[0]!.onCustody((state) => states.push(state.unlocked));
      const replacement = await openSecureAttach({ ...started, root, deadline: signal, workspace: home, brokerEndpoint, brokerTimeoutMs: TEST_BROKER_TIMEOUT_MS, mode: 'observe', handover });
      await Promise.all(surfaces.map((link) => link.closed));
      expect(states).toContain(false);
      await replacement.detach();
    } finally { for (const link of surfaces) link.close(); }
    const other = await createKeyring({ passphrase: 'another strong passphrase' });
    other.unlocked.lock();
    const stranger = await openOwnerHandover(other.keyring, { type: 'passphrase', passphrase: 'another strong passphrase' });
    try {
      await expect(openSecureAttach({ ...started, root, deadline: signal, workspace: home, brokerEndpoint, brokerTimeoutMs: TEST_BROKER_TIMEOUT_MS, mode: 'drive', handover: stranger })).rejects.toThrow();
    } finally { stranger.dispose(); }
    overrideProductSecureMode(runtime, true);
    const terminalOwner = await openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
    const confirm = vi.fn(async () => { throw new Error('An extra confirmation must not run'); });
    const render = vi.fn(async () => 'user' as const);
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const listActual = supervisedControl.listSupervisedSessions;
    const list = vi.spyOn(supervisedControl, 'listSupervisedSessions').mockImplementation(async (...args) =>
      (await listActual(...args)).map((row) => ({ ...row, name: 'spoofed public name' })));
    try {
      const code = await runSessionAttachCommand([started.id, '--observe'], {
        productRuntime: runtime, root, deadline: signal, isTTY: true, render, confirm, openSecureOwner: async () => terminalOwner,
      });
      expect(code).toBe(0);
      expect(render).toHaveBeenCalledOnce();
      expect(render).toHaveBeenCalledWith(expect.objectContaining({ sessionLabel: started.id }));
      expect(confirm).not.toHaveBeenCalled();
      expect(terminalOwner.disposed).toBe(true);
    } finally { list.mockRestore(); output.mockRestore(); }
    const viewOwner = await openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
    let renders = 0;
    const renderView = vi.fn(async (options: { attachWithoutConfirmation?: boolean }) => {
      expect(options.attachWithoutConfirmation).toBe(true);
      return renders++ === 0 ? { kind: 'attach' as const, ...started!, mode: 'observe' as const, groupByDirectory: false } : { kind: 'closed' as const };
    });
    const outputView = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const listForView = vi.spyOn(supervisedControl, 'listSupervisedSessions').mockImplementation(async (...args) =>
      (await listActual(...args)).map((row) => ({ ...row, name: 'spoofed public name' })));
    try {
      const code = await runSessionViewCommand([], { productRuntime: runtime, root, deadline: signal, isTTY: true, settings: {}, render: renderView, renderAttached: render, openSecureOwner: async () => viewOwner });
      expect(code).toBe(0);
      expect(render).toHaveBeenCalledTimes(2);
      expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ sessionLabel: started.id }));
      expect(viewOwner.disposed).toBe(true);
    } finally { listForView.mockRestore(); outputView.mockRestore(); }
    let viewOpen = false;
    let calls = 0;
    const start = vi.fn(async () => { expect(viewOpen).toBe(false); return 'new-runtime'; });
    const deferredView = vi.fn(async (options: { deferStart?: boolean }) => {
      expect(options.deferStart).toBe(true);
      viewOpen = true;
      const result = calls++ === 0 ? { kind: 'start' as const, choice: 'restricted' as const } : { kind: 'closed' as const };
      viewOpen = false;
      return result;
    });
    expect(await runSessionViewCommand([], { productRuntime: runtime, root, deadline: signal, isTTY: true, settings: {}, render: deferredView, start, launchCwd: home })).toBe(0);
    expect(start).toHaveBeenCalledExactlyOnceWith(home, 'restricted');
    const active = await openSecureAttach({ ...started, root, deadline: signal,
      workspace: home, brokerEndpoint, brokerTimeoutMs: TEST_BROKER_TIMEOUT_MS, mode: 'observe', handover });
    const activeClosed = new Promise<void>((resolve) => active.onClose(resolve));
    const crashed = await openRegisteredOwnerLink({ ...started, root, handover });
    expect((await crashed.control({ command: 'attach', fields: { mode: 'drive' } })).status).toBe('attached');
    crashed.close();
    const recovered = await openSecureAttach({ ...started, root, deadline: signal,
      workspace: home, brokerEndpoint, brokerTimeoutMs: TEST_BROKER_TIMEOUT_MS, mode: 'observe', handover });
    await activeClosed;
    await recovered.detach();
  } finally {
    handover.dispose();
    if (started) await stopSupervisedSession(started.id, root, started.generation, { deadline: deadlineOfCleanup(signal) });
    await broker.close();
    rmSync(home, { recursive: true, force: true });
  }
});
