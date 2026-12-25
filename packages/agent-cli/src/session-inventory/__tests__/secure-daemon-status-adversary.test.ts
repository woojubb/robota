import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, createConnection } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { openOwnerHandover, serializeKeyring } from '@robota-sdk/agent-keyring';
import { deadlineOfCleanup, proveWorkspaceDaemon, stopSupervisedSession } from '@robota-sdk/agent-local-host';
import { expect, it, onTestFinished, vi } from 'vitest';

import { createTestBinaryEnvironment, createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { noStartDeadline } from '../../__tests__/helpers/start-deadline.js';
import { startTestRuntimeBroker } from '../../__tests__/helpers/test-workspace-root-broker.js';
import { overrideProductSecureMode } from '../../product/session-sealing.js';
import { FIXTURE_PASSPHRASE, fixtureKeyring } from '../../secure/__tests__/helpers.js';
import { launchCertifiedRuntime } from '../certified-runtime-launch.js';
import { runDaemonAttachCommand } from '../daemon-attach-command.js';
import { runDaemonCommand } from '../daemon-command.js';
import { listSupervisedSessions, resolveSupervisedDirectory } from '../supervised-session-control.js';

// Secure conversations are unavailable on Windows, so there is no secure daemon to forge the status of.
const secureIt = it.skipIf(process.platform === 'win32');

// Every link the launches, the proofs and the attaches of both cases open has ten seconds to open, whatever the
// test allows: the `agent-transport` release that `agent-local-host` is pinned to takes no limit. Once the pin
// takes one, `openRegisteredOwnerLink` and `openRegisteredSpawnerLink` must pass it on, `serve-mode.ts` must
// take one for the runtime's side of the handshake, and the test must give its own.

secureIt('refuses forged daemon status relayed to either real runtime', async ({ signal }) => {
  const home = realpathSync(mkdtempSync(join(realpathSync('/tmp'), 'sd-')));
  const env = createTestBinaryEnvironment(home, { PRODUCT_TELEMETRY_ENABLED: '0' });
  const runtime = createTestProductRuntime('test-product', env);
  const root = resolveSupervisedDirectory(runtime);
  const { keyring } = await fixtureKeyring();
  mkdirSync(dirname(runtime.layout.userPaths.keyring), { recursive: true, mode: 0o700 });
  writeFileSync(runtime.layout.userPaths.keyring, serializeKeyring(keyring), { mode: 0o600 });
  const broker = await startTestRuntimeBroker(runtime);
  onTestFinished(async () => {
    await broker.close();
    rmSync(home, { recursive: true, force: true });
  });
  const owner = await openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
  const entrypoint = fileURLToPath(new URL('../../testing/secure-runtime-entry.ts', import.meta.url));
  const execArgs = ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href, '--conditions=product-source'];
  let ordinary: Awaited<ReturnType<typeof launchCertifiedRuntime>> | undefined;
  let daemon: Awaited<ReturnType<typeof launchCertifiedRuntime>> | undefined;
  try {
    ordinary = await launchCertifiedRuntime(home, { productRuntime: runtime, root, env, handover: owner, deadline: noStartDeadline(), entrypoint, execArgs });
    daemon = await launchCertifiedRuntime(home, { productRuntime: runtime, root, env, handover: owner, deadline: noStartDeadline(), entrypoint, execArgs, daemonRole: true });
    overrideProductSecureMode(runtime, true);
    const socketFor = (id: string): string => join(root, `${createHash('sha256').update(id).digest('hex').slice(0, 16)}.sock`);
    const publicSocket = socketFor(ordinary.id);
    const realSocket = `${publicSocket}.real`;
    renameSync(publicSocket, realSocket);
    let destination = realSocket;
    let proofBytes = 0;
    let stall = false;
    let stalledAsked: (() => void) | undefined;
    let stalledClosed: (() => void) | undefined;
    const fake = createServer((socket) => {
      let pending = Buffer.alloc(0);
      const read = (chunk: Buffer): void => {
        pending = Buffer.concat([pending, chunk]);
        const end = pending.indexOf(10);
        if (end < 0) return;
        socket.off('data', read);
        const request = JSON.parse(pending.subarray(0, end).toString()) as { command: string; id?: string; generation?: string };
        if (request.command === 'status') {
          socket.end(`${JSON.stringify({ id: ordinary!.id, generation: ordinary!.generation, status: 'running', cwd: home, daemon: true, restricted: true, certified: true })}\n`);
          return;
        }
        if (stall) {
          socket.once('close', () => stalledClosed?.());
          stalledAsked?.();
          return;
        }
        const upstream = createConnection(destination);
        let challengeArrived = false;
        upstream.on('data', () => { challengeArrived = true; });
        socket.on('data', (bytes: Buffer) => { if (challengeArrived) proofBytes += bytes.length; });
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
        upstream.on('connect', () => { upstream.write(pending); socket.pipe(upstream).pipe(socket); });
      };
      socket.on('data', read);
    });
    await new Promise<void>((resolve) => fake.listen(publicSocket, resolve));
    const onlyOrdinary: typeof listSupervisedSessions = async (...args) => (await listSupervisedSessions(...args)).filter((row) => row.id === ordinary!.id);
    const openSecureOwner = () => openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
    const stdout: string[] = [];
    const stderr: string[] = [];
    const base = { productRuntime: runtime, cwd: home, root, deadline: signal, list: onlyOrdinary, openSecureOwner, env: () => env,
      admit: async () => { throw new Error('Unexpected launch'); }, trusted: async () => false,
      stdout: (value: string) => stdout.push(value), stderr: (value: string) => stderr.push(value) };
    const render = vi.fn(async () => 'user' as const);
    const errorSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const outputSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      for (const target of [realSocket, socketFor(daemon.id)]) {
        destination = target;
        proofBytes = 0;
        expect(await runDaemonCommand(['start', '--restricted-workspace'], base)).toBe(1);
        expect(stderr.join('')).toMatch(target === realSocket ? /unexpected launch/i : /unproven runtime/i);
        expect(await runDaemonAttachCommand(['--attach'], { productRuntime: runtime, cwd: home, root, deadline: signal, list: onlyOrdinary, isTTY: true, openSecureOwner, render })).toBe(1);
        expect(render).not.toHaveBeenCalled();
        if (target !== realSocket) expect(proofBytes).toBe(0);
      }
      stall = true;
      const closed = new Promise<void>((resolve) => { stalledClosed = resolve; });
      // The proof is out of time once the runtime has its request and says nothing.
      const outOfTime = new AbortController();
      stalledAsked = () => outOfTime.abort();
      const rows = await onlyOrdinary(root, undefined, { cwd: home, includeCwd: true, includeDaemon: true, includeGeneration: true, deadline: signal });
      const candidate = rows[0];
      if (!candidate?.generation || candidate.daemon !== true) throw new Error('Missing forged candidate');
      const realRows = await listSupervisedSessions(root, undefined, { cwd: home, includeCwd: true, includeDaemon: true, includeGeneration: true, deadline: signal });
      const realDaemon = realRows.find((row) => row.id === daemon!.id);
      if (!realDaemon?.generation || realDaemon.daemon !== true) throw new Error('Missing real daemon candidate');
      await expect(proveWorkspaceDaemon({ root, workspace: home, handover: owner,
        candidates: [{ ...candidate, generation: candidate.generation }, { ...realDaemon, generation: realDaemon.generation }], deadline: outOfTime.signal,
      })).rejects.toThrow(/proof timed out/i);
      await closed;
    } finally {
      outputSpy.mockRestore(); errorSpy.mockRestore();
      await new Promise<void>((resolve) => fake.close(() => resolve()));
      if (existsSync(publicSocket)) unlinkSync(publicSocket);
      renameSync(realSocket, publicSocket);
    }
  } finally {
    owner.dispose();
    if (ordinary) await stopSupervisedSession(ordinary.id, root, ordinary.generation, { deadline: deadlineOfCleanup(signal) });
    if (daemon) await stopSupervisedSession(daemon.id, root, daemon.generation, { deadline: deadlineOfCleanup(signal) });
  }
});

secureIt('finds a real daemon despite forged public role or workspace', async ({ signal }) => {
  const home = realpathSync(mkdtempSync(join(realpathSync('/tmp'), 'sd-hide-')));
  const env = createTestBinaryEnvironment(home, { PRODUCT_TELEMETRY_ENABLED: '0' });
  const runtime = createTestProductRuntime('test-product', env);
  const root = resolveSupervisedDirectory(runtime);
  const { keyring } = await fixtureKeyring();
  mkdirSync(dirname(runtime.layout.userPaths.keyring), { recursive: true, mode: 0o700 });
  writeFileSync(runtime.layout.userPaths.keyring, serializeKeyring(keyring), { mode: 0o600 });
  const broker = await startTestRuntimeBroker(runtime);
  onTestFinished(async () => {
    await broker.close();
    rmSync(home, { recursive: true, force: true });
  });
  const owner = await openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
  const entrypoint = fileURLToPath(new URL('../../testing/secure-runtime-entry.ts', import.meta.url));
  const execArgs = ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href, '--conditions=product-source'];
  let daemon: Awaited<ReturnType<typeof launchCertifiedRuntime>> | undefined;
  try {
    daemon = await launchCertifiedRuntime(home, { productRuntime: runtime, root, env, handover: owner, deadline: noStartDeadline(), entrypoint, execArgs, daemonRole: true });
    overrideProductSecureMode(runtime, true);
    const publicSocket = join(root, `${createHash('sha256').update(daemon.id).digest('hex').slice(0, 16)}.sock`);
    const realSocket = `${publicSocket}.real`;
    renameSync(publicSocket, realSocket);
    let forged = { daemon: false, cwd: home };
    let unavailable = false;
    const fake = createServer((socket) => {
      let pending = Buffer.alloc(0);
      const read = (chunk: Buffer): void => {
        pending = Buffer.concat([pending, chunk]);
        const end = pending.indexOf(10);
        if (end < 0) return;
        socket.off('data', read);
        const request = JSON.parse(pending.subarray(0, end).toString()) as { command: string };
        if (request.command === 'status') {
          if (unavailable) { socket.end('{}\n'); return; }
          socket.end(`${JSON.stringify({ id: daemon!.id, generation: daemon!.generation, status: 'running', ...forged })}\n`);
          return;
        }
        const upstream = createConnection(realSocket);
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
        upstream.on('connect', () => { upstream.write(pending); socket.pipe(upstream).pipe(socket); });
      };
      socket.on('data', read);
    });
    await new Promise<void>((resolve) => fake.listen(publicSocket, resolve));
    const launchSecure = vi.fn(async () => { throw new Error('duplicate daemon'); });
    const stdout: string[] = [];
    const outputSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const errorSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      for (const report of [{ daemon: false, cwd: home }, { daemon: true, cwd: '/different-workspace' }]) {
        forged = report;
        const result = await runDaemonCommand(['start'], { productRuntime: runtime, cwd: home, root, deadline: signal, env: () => env,
          openSecureOwner: () => openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE }),
          admit: async () => {}, trusted: async () => false, launchSecure,
          stdout: (value) => stdout.push(value), stderr: () => {} });
        expect(result).toBe(0);
        expect(stdout.join('')).toContain(daemon.id);
        expect(launchSecure).not.toHaveBeenCalled();
        const render = vi.fn(async () => 'user' as const);
        const attached = await runDaemonAttachCommand(['--attach'], { productRuntime: runtime, cwd: home, root, deadline: signal,
          isTTY: true, render,
          openSecureOwner: () => openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE }),
        });
        expect(attached, JSON.stringify(errorSpy.mock.calls)).toBe(0);
        expect(render).toHaveBeenCalledOnce();
      }
      unavailable = true;
      expect(await runDaemonCommand(['start'], { productRuntime: runtime, cwd: home, root, deadline: signal, env: () => env,
        openSecureOwner: () => openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE }),
        admit: async () => {}, trusted: async () => false, launchSecure,
        stdout: () => {}, stderr: () => {} })).toBe(1);
      expect(launchSecure).not.toHaveBeenCalled();
    } finally {
      outputSpy.mockRestore(); errorSpy.mockRestore();
      await new Promise<void>((resolve) => fake.close(() => resolve()));
      if (existsSync(publicSocket)) unlinkSync(publicSocket);
      renameSync(realSocket, publicSocket);
    }
  } finally {
    owner.dispose();
    if (daemon) await stopSupervisedSession(daemon.id, root, daemon.generation, { deadline: deadlineOfCleanup(signal) });
  }
});
