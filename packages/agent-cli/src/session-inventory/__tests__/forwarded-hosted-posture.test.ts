// @runs-on darwin (and Linux): process start, pipes and ownership differ by platform.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { completeSpawnerPair } from '@robota-sdk/agent-transport/link';
import { afterEach, expect, it } from 'vitest';

import { createTestBinaryEnvironment, createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { NO_TIMEOUT } from '../../__tests__/helpers/start-deadline.js';
import { startTestRuntimeBroker } from '../../__tests__/helpers/test-workspace-root-broker.js';

import type { ChildProcess } from 'node:child_process';
import type { ITestBrokerProcess } from '@robota-sdk/agent-local-host/testing';

const homes: string[] = [];
const brokers: ITestBrokerProcess[] = [];
const children: Array<{ child: ChildProcess; closed: Promise<unknown[]> }> = [];
// Cleanup is here, not in the case: a runtime that never answers leaves the case waiting to its limit.
afterEach(async () => {
  for (const { child, closed } of children.splice(0)) {
    child.kill();
    await closed;
  }
  for (const broker of brokers.splice(0)) await broker.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

// Only a secure runtime takes a forwarded environment, and secure conversations are unavailable on Windows.
const secureIt = it.skipIf(process.platform === 'win32');

secureIt('cannot erase an initially hosted posture through forwarded IPC', async () => {
  const home = realpathSync(mkdtempSync(join(process.platform === 'win32' ? tmpdir() : realpathSync('/tmp'), 'hosted-fd-')));
  homes.push(home);
  const id = '7bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
  const fixture = fileURLToPath(new URL('../../testing/secure-runtime-entry.ts', import.meta.url));
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  const child = spawn(process.execPath, ['--import', tsx, '--conditions=product-source', fixture, '--serve', '--supervised-session-id', id, '--supervised-spawner-pair', '--supervised-forwarded-environment', '--restricted-workspace'], {
    cwd: home, env: createTestBinaryEnvironment(home, { PRODUCT_RUNTIME_POSTURE: 'hosted', PRODUCT_TELEMETRY_ENABLED: '0' }), stdio: ['ignore', 'pipe', 'pipe', 'ipc', 'pipe'],
  });
  const closed = once(child, 'close');
  children.push({ child, closed });
  let stderr = '';
  let requested = false;
  child.stderr?.on('data', (part: Buffer) => { stderr += part.toString(); });
  child.on('message', (message: unknown) => {
    if (typeof message === 'object' && message !== null && 'kind' in message && message.kind === 'forwarded-environment-needed') {
      requested = true;
      child.send({ kind: 'forwarded-environment', id, environment: { PRODUCT_RUNTIME_POSTURE: 'local' } });
    } else if (typeof message === 'object' && message !== null && 'kind' in message && message.kind === 'ready') child.kill();
  });
  const pipe = child.stdio[4];
  if (!(pipe instanceof Duplex)) throw new Error('Missing spawner pipe');
  const pair = await completeSpawnerPair(pipe, NO_TIMEOUT).catch(async (error: unknown) => {
    await closed;
    throw new Error(`Pair failed: ${stderr}`, { cause: error });
  });
  pair.spawnerKey.wipe();
  const [code] = await closed;
  expect(code).not.toBe(0);
  expect(requested).toBe(false);
  expect(stderr).toMatch(/hosted runtime admission refused/i);
});

secureIt.each([
  { UNAPPROVED_SYNTHETIC: 'unapproved' },
  { PATH: '/attacker/bin' },
  { NODE_OPTIONS: '--require=/tmp/unapproved.js' },
  { PRODUCT_TELEMETRY_UNAPPROVED: 'unapproved' },
  { PRODUCT_TELEMETRY_ENABLED: '1', PRODUCT_TELEMETRY_TRACES: 'otlp', PRODUCT_TELEMETRY_OTLP_PROTOCOL: 'http/protobuf', PRODUCT_TELEMETRY_OTLP_ENDPOINT: 'https://example.com' },
])('rejects an IPC environment not admitted by the runtime', async (environment) => {
  const home = realpathSync(mkdtempSync(join(process.platform === 'win32' ? tmpdir() : realpathSync('/tmp'), 'unapproved-fd-')));
  homes.push(home);
  const env = createTestBinaryEnvironment(home, { PRODUCT_TELEMETRY_ENABLED: '0' });
  // The runtime asks its broker about the folder before it looks at the environment it was handed.
  brokers.push(await startTestRuntimeBroker(createTestProductRuntime('test-product', env)));
  const id = '7bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
  const fixture = fileURLToPath(new URL('../../testing/secure-runtime-entry.ts', import.meta.url));
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  const child = spawn(process.execPath, ['--import', tsx, '--conditions=product-source', fixture, '--serve', '--supervised-session-id', id, '--supervised-spawner-pair', '--supervised-forwarded-environment', '--restricted-workspace'], {
    cwd: home, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc', 'pipe'],
  });
  const closed = once(child, 'close');
  children.push({ child, closed });
  let stderr = '';
  let ready = false;
  child.stderr?.on('data', (part: Buffer) => { stderr += part.toString(); });
  child.on('message', (message: unknown) => {
    if (typeof message === 'object' && message !== null && 'kind' in message && message.kind === 'forwarded-environment-needed') {
      child.send({ kind: 'forwarded-environment', id, environment });
    } else if (typeof message === 'object' && message !== null && 'kind' in message && message.kind === 'ready') { ready = true; child.kill(); }
  });
  const pipe = child.stdio[4];
  if (!(pipe instanceof Duplex)) throw new Error('Missing spawner pipe');
  const pair = await completeSpawnerPair(pipe, NO_TIMEOUT).catch(async (error: unknown) => {
    await closed;
    throw new Error(`Pair failed: ${stderr}`, { cause: error });
  });
  pair.spawnerKey.wipe();
  await closed;
  expect(ready).toBe(false);
  expect(stderr).toMatch(/forwarded.*not admitted/i);
});
