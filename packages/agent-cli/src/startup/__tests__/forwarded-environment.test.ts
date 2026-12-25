// @runs-on darwin win32 (and Linux): process start, pipes and ownership differ by platform.
import { spawn, type ChildProcess } from 'node:child_process';
import { on, once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, expect, it } from 'vitest';

const fixture = fileURLToPath(new URL('../../testing/forwarded-environment-reader.ts', import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const children: ChildProcess[] = [];
const ID = '7bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
});

/** Without `timeoutMs` the reader waits as long as the product does. */
async function reader(timeoutMs?: number) {
  const child = spawn(process.execPath, ['--import', tsx, '--conditions=product-source', fixture, '--supervised-session-id', ID], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { PATH: process.env.PATH ?? '', ...(timeoutMs === undefined ? {} : { FORWARDED_TEST_TIMEOUT_MS: String(timeoutMs) }) } });
  children.push(child);
  // Listening from the start and queued, so no message passes while the test is between two reads.
  const messages = on(child, 'message', { close: ['close'] });
  let stderr = '';
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const next = async (): Promise<unknown> => {
    const { value, done } = await messages.next();
    if (done === true) throw new Error(`The reader ended without a message: ${stderr}`);
    return (value as unknown[])[0];
  };
  expect(await next()).toEqual({ kind: 'forwarded-environment-needed', id: ID });
  return { child, next };
}

it('accepts a bounded string environment from its private admission channel', async () => {
  const { child, next } = await reader();
  child.send({ kind: 'forwarded-environment', id: ID, environment: { APPROVED_KEY: 'synthetic' }, availableCredentialNames: ['UNSELECTED'] });
  expect(await next()).toEqual({ result: 'accepted', environment: { APPROVED_KEY: 'synthetic' }, availableCredentialNames: ['UNSELECTED'] });
});

it.each([
  { kind: 'forwarded-environment', id: 'different', environment: {} },
  { kind: 'forwarded-environment', id: ID, environment: { 'BAD-NAME': 'x' } },
  { kind: 'forwarded-environment', id: ID, environment: { KEY: 7 } },
  { kind: 'forwarded-environment', id: ID, environment: { KEY: 'x'.repeat(129 * 1024) } },
  { kind: 'forwarded-environment', id: ID, environment: { PRODUCT_RUNTIME_POSTURE: 'local' } },
  { kind: 'forwarded-environment', id: ID, environment: { PRODUCT_HOSTED_RUNTIME_CONFIG: '/tmp/hosted.json' } },
  { kind: 'forwarded-environment', id: ID, environment: {}, availableCredentialNames: ['DUPLICATE', 'DUPLICATE'] },
  { kind: 'forwarded-environment', id: ID, environment: {}, availableCredentialNames: ['BAD-NAME'] },
  { kind: 'forwarded-environment', id: ID, environment: {}, availableCredentialNames: Array.from({ length: 257 }, (_, i) => `NAME_${i}`) },
  { kind: 'forwarded-environment', id: ID, environment: {}, availableCredentialNames: [3] },
])('rejects malformed admission without accepting it', async (message) => {
  const { child, next } = await reader();
  child.send(message);
  expect(await next()).toMatchObject({ result: 'refused', message: expect.stringMatching(/malformed/) });
});

it('refuses when its parent sends no admission in time', async () => {
  const { next } = await reader(500);
  expect(await next()).toMatchObject({ result: 'refused', message: expect.stringMatching(/timed out/) });
});

it('ends if its parent disconnects before admitting the environment', async () => {
  const { child } = await reader();
  const exited = once(child, 'exit');
  child.disconnect();
  expect((await exited)[0]).toBe(1);
});
