// @runs-on darwin (and Linux): process start, pipes and ownership differ by platform.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createKeyring, openOwnerHandover, serializeKeyring } from '@robota-sdk/agent-keyring';
import { createWorkspaceDaemonProver, deadlineOfCleanup, listRegisteredCandidates, openRegisteredOwnerLink, stopSupervisedSession } from '@robota-sdk/agent-local-host';
import { afterEach, expect, it, vi } from 'vitest';

import { createTestBinaryEnvironment, createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { noStartDeadline } from '../../__tests__/helpers/start-deadline.js';
import { startTestRuntimeBroker } from '../../__tests__/helpers/test-workspace-root-broker.js';
import { overrideProductSecureMode } from '../../product/session-sealing.js';
import { FIXTURE_PASSPHRASE, fixtureKeyring } from '../../secure/__tests__/helpers.js';
import { launchCertifiedRuntime } from '../certified-runtime-launch.js';
import { runDaemonCommand } from '../daemon-command.js';
import { runDaemonAttachCommand } from '../daemon-attach-command.js';
import { listSupervisedSessions, resolveSupervisedDirectory } from '../supervised-session-control.js';

import type { ITestBrokerProcess } from '@robota-sdk/agent-local-host/testing';

const roots: string[] = [];
const brokers: ITestBrokerProcess[] = [];
afterEach(async () => {
  for (const broker of brokers.splice(0)) await broker.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const isWindows = process.platform === 'win32';
// Secure conversations are unavailable on Windows: a runtime that would hold them refuses to start there.
const secureIt = it.skipIf(isWindows);

// Every link the secure cases open, themselves or through the launch, the commands and the proof, has ten
// seconds to open, whatever the test allows: the `agent-transport` release that `agent-local-host` is pinned to
// takes no limit. Once the pin takes one, `openRegisteredOwnerLink` and `openRegisteredSpawnerLink` must pass
// it on, `serve-mode.ts` must take one for the runtime's side of the handshake, and the test must give its own.

/** `daemon start` in secure mode, as the person types it, with the runtime started from source in `workspace`. */
async function startSecureDaemon(deadline: AbortSignal, workspace?: string) {
  const home = realpathSync(mkdtempSync(join(isWindows ? tmpdir() : realpathSync('/tmp'), 'cert-')));
  roots.push(home);
  const env = createTestBinaryEnvironment(home, { PRODUCT_TELEMETRY_ENABLED: '0' });
  const runtime = createTestProductRuntime('test-product', env);
  overrideProductSecureMode(runtime, true);
  // On Windows the start is refused before anything asks for a broker.
  if (!isWindows) brokers.push(await startTestRuntimeBroker(runtime));
  const root = resolveSupervisedDirectory(runtime);
  const { keyring } = await fixtureKeyring();
  const output: string[] = [];
  const errors: string[] = [];
  const code = await runDaemonCommand(['start', '--json', '--restricted-workspace'], {
    productRuntime: runtime, cwd: workspace ?? home, root, deadline, env: () => env, admit: async () => {}, trusted: async () => false,
    stdout: (s) => output.push(s), stderr: (s) => errors.push(s),
    openSecureOwner: () => openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE }),
    launchSecure: (cwd, options) => launchCertifiedRuntime(cwd, { ...options,
      entrypoint: fileURLToPath(new URL('../../testing/secure-runtime-entry.ts', import.meta.url)),
      execArgs: ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href, '--conditions=product-source'] }),
  });
  return { root, code, output: output.join(''), errors: errors.join('') };
}

it.runIf(isWindows)('says at a daemon start that secure conversations are not for Windows, and leaves no runtime', async ({ signal }) => {
  // Not a directory this test removes: the source loader's compiler runs in the runtime's directory and can
  // outlive it for a moment, and Windows does not remove a directory a process runs in.
  const { root, code, output, errors } = await startSecureDaemon(signal, process.cwd());

  expect(code).toBe(1);
  expect(errors).toContain('Secure conversations are unavailable on Windows in this release.');
  expect(output).toBe('');
  expect(await listSupervisedSessions(root)).toEqual([]);
});

secureIt('certifies a real launched runtime and assigns its daemon role under owner proof', async ({ signal }) => {
  const home = realpathSync(mkdtempSync(join(realpathSync('/tmp'), 'cert-')));
  roots.push(home);
  const env = createTestBinaryEnvironment(home, { PRODUCT_TELEMETRY_ENABLED: '0' });
  const runtime = createTestProductRuntime('test-product', env);
  brokers.push(await startTestRuntimeBroker(runtime));
  const root = resolveSupervisedDirectory(runtime);
  const { keyring } = await fixtureKeyring();
  mkdirSync(dirname(runtime.layout.userPaths.keyring), { recursive: true, mode: 0o700 });
  writeFileSync(runtime.layout.userPaths.keyring, serializeKeyring(keyring), { mode: 0o600 });
  const handover = await openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
  try {
    const started = await launchCertifiedRuntime(home, { productRuntime: runtime, env, restricted: true, root, deadline: noStartDeadline(),
      entrypoint: fileURLToPath(new URL('../../testing/secure-runtime-entry.ts', import.meta.url)),
      execArgs: ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href, '--conditions=product-source'],
      handover, daemonRole: true });
    const owner = await openRegisteredOwnerLink({ root, ...started, handover });
    try {
      const candidates = await listRegisteredCandidates(root);
      const prover = createWorkspaceDaemonProver({
        open: ({ id, generation }, signal) => openRegisteredOwnerLink({ root, id, generation, handover, signal }),
      });
      const proof = prover.start({ workspace: home, candidates, deadline: signal });
      await expect(proof.result).resolves.toMatchObject({ id: started.id, generation: started.generation, daemon: true, control: 'available', restricted: true });
      await proof.settled;
      const rows = await listSupervisedSessions(root, undefined, { includeGeneration: true, includeDaemon: true, includeSecure: true, deadline: signal });
      expect(rows.find((row) => row.id === started.id)).toMatchObject({ daemon: true, secure: { certified: true }, generation: started.generation });
      overrideProductSecureMode(runtime, true);
      const output: string[] = [];
      const errors: string[] = [];
      const stranger = await createKeyring({ passphrase: 'another strong passphrase' });
      stranger.unlocked.lock();
      const base = { productRuntime: runtime, cwd: home, root, deadline: signal, env: () => env, admit: async () => { throw new Error('Unexpected launch'); },
        trusted: async () => false, stdout: (s: string) => output.push(s), stderr: (s: string) => errors.push(s) };
      const refused = await runDaemonCommand(['start', '--json'], { ...base, openSecureOwner: () => openOwnerHandover(stranger.keyring, { type: 'passphrase', passphrase: 'another strong passphrase' }) });
      expect(refused).toBe(1);
      expect(errors.join('')).toMatch(/unproven runtime/i);
      const reused = await runDaemonCommand(['start', '--json'], { ...base, openSecureOwner: () => openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE }) });
      expect(reused).toBe(0);
      expect(JSON.parse(output.join(''))).toEqual({ id: started.id, generation: started.generation, mode: 'secure' });
      const attachOwner = await openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
      const render = vi.fn(async () => 'user' as const);
      const confirm = vi.fn(async () => { throw new Error('Unexpected second confirmation'); });
      const outputSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      try {
        const spoofName: typeof listSupervisedSessions = async (...args) => (await listSupervisedSessions(...args)).map((row) => ({ ...row, name: 'spoofed public name' }));
        const attached = await runDaemonAttachCommand(['--attach'], { productRuntime: runtime, cwd: home, root, deadline: signal, list: spoofName, isTTY: true, render, confirm, openSecureOwner: async () => attachOwner });
        expect(attached).toBe(0);
        expect(render).toHaveBeenCalledOnce();
        expect(render).toHaveBeenCalledWith(expect.objectContaining({ sessionLabel: started.id }));
        expect(confirm).not.toHaveBeenCalled();
        expect(attachOwner.disposed).toBe(true);
      } finally { outputSpy.mockRestore(); }
    } finally {
      owner.close();
      await stopSupervisedSession(started.id, root, started.generation, { deadline: deadlineOfCleanup(signal) });
    }
  } finally { handover.dispose(); }
});

secureIt('starts and certifies a daemon through the secure daemon command', async ({ signal }) => {
  const { root, code, output, errors } = await startSecureDaemon(signal);
  expect(code, errors).toBe(0);
  const result = JSON.parse(output) as { id: string; generation: string; mode: string };
  expect(result.mode).toBe('secure');
  try {
    const rows = await listSupervisedSessions(root, undefined, { includeGeneration: true, includeDaemon: true, includeSecure: true, deadline: signal });
    expect(rows.find((row) => row.id === result.id)).toMatchObject({ daemon: true, secure: { certified: true }, generation: result.generation });
  } finally { await stopSupervisedSession(result.id, root, result.generation, { deadline: deadlineOfCleanup(signal) }); }
});

secureIt('stops a proved runtime when certification fails', async ({ signal }) => {
  const home = realpathSync(mkdtempSync(join(realpathSync('/tmp'), 'cert-')));
  roots.push(home);
  const env = createTestBinaryEnvironment(home, { PRODUCT_TELEMETRY_ENABLED: '0' });
  const runtime = createTestProductRuntime('test-product', env);
  brokers.push(await startTestRuntimeBroker(runtime));
  const root = resolveSupervisedDirectory(runtime);
  const { keyring } = await fixtureKeyring();
  const handover = await openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
  try {
    vi.spyOn(handover, 'certify').mockImplementation(() => { throw new Error('Certification refused'); });
    await expect(launchCertifiedRuntime(home, { productRuntime: runtime, env, restricted: true, root, deadline: noStartDeadline(),
      entrypoint: fileURLToPath(new URL('../../testing/secure-runtime-entry.ts', import.meta.url)),
      execArgs: ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href, '--conditions=product-source'],
      handover, daemonRole: true })).rejects.toThrow(/certification refused/i);
    expect(await listSupervisedSessions(root)).toEqual([]);
  } finally { handover.dispose(); }
});
