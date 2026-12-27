import { createServer } from 'node:http';
import { once } from 'node:events';

import { SendMessageRequest, TaskState } from '@a2a-js/sdk';
import { ClientFactory, JsonRpcTransportFactory, RestTransportFactory } from '@a2a-js/sdk/client';
import express from 'express';
import { afterEach, expect, it } from 'vitest';

import { createA2ARouter } from '../express.js';
import { connectA2A } from '../index.js';
import { createA2ATool } from '../tool.js';

import type { TA2ARun } from '../express.js';

const servers = new Set<ReturnType<typeof createServer>>();
afterEach(async () => {
  for (const server of servers) {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    servers.delete(server);
  }
});

async function serve(run: TA2ARun) {
  const app = express();
  const server = createServer(app);
  servers.add(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback address.');
  const origin = 'http://127.0.0.1:' + address.port;
  app.use(
    createA2ARouter({
      origin,
      name: 'Local assistant',
      description: 'Replies to a test message',
      version: '1.0.0',
      run,
      authenticate: (token) => (['first', 'second'].includes(token) ? token : undefined),
    }),
  );
  return {
    origin,
    connect: (token = 'first', path = '/a2a') =>
      connectA2A(origin, { auth: { endpoint: origin + path, token: () => token } }),
  };
}

it.each(['JSONRPC', 'HTTP+JSON'])('serves the unwrapped official %s client', async (binding) => {
  const { origin } = await serve((text, { principal }) => principal + ' read ' + text);
  const fetchImpl: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('Authorization', 'Bearer first');
    return fetch(input, { ...init, headers });
  };
  const factory = new ClientFactory({
    transports: [
      binding === 'JSONRPC'
        ? new JsonRpcTransportFactory({ fetchImpl })
        : new RestTransportFactory({ fetchImpl }),
    ],
  });
  const remote = await factory.createFromUrl(origin);
  expect(remote.protocolVersion).toBe('1.0');
  const reply = await remote.sendMessage(
    SendMessageRequest.fromJSON({
      message: {
        role: 'ROLE_USER',
        messageId: 'abc',
        contextId: 'context',
        parts: [{ text: 'two ' }, { text: 'parts' }],
      },
    }),
  );
  expect(reply).toMatchObject({
    contextId: 'context',
    status: { state: TaskState.TASK_STATE_COMPLETED },
    artifacts: [{ parts: [{ content: { $case: 'text', value: 'first read two parts' } }] }],
  });
});

it('receives text artifacts in order, preserves their identity and isolates task reads', async () => {
  const { connect } = await serve(async function* (text) {
    yield text;
    yield ' again';
  });
  const remote = await connect();
  const updates = [];
  for await (const update of remote.stream('once')) updates.push(update);
  const initial = updates[0];
  if (initial?.kind !== 'task') throw new Error('Expected a task first.');
  expect(updates.at(-1)).toMatchObject({ kind: 'status', state: 'completed', id: initial.id });
  const parts = updates.filter((event) => event.kind === 'artifact');
  expect(parts.map((part) => part.text).join('')).toBe('once again');
  expect(new Set(parts.map((part) => part.artifactId)).size).toBe(1);
  expect(parts.at(-1)?.lastChunk).toBe(true);
  expect(await remote.get(initial.id)).toMatchObject({ state: 'completed', text: 'once again' });
  const second = await connect('second');
  await expect(second.get(initial.id)).rejects.toThrow(/not found/iu);
  await expect(second.cancel(initial.id)).rejects.toThrow(/not found/iu);
});

it('cancels a running task and ignores late output', async () => {
  const stopped = Promise.withResolvers<void>();
  const { connect } = await serve(async (_text, { signal }) => {
    signal.addEventListener('abort', () => stopped.resolve(), { once: true });
    await stopped.promise;
    return 'late';
  });
  const remote = await connect();
  const task = await remote.send('wait', { returnImmediately: true });
  if (task.kind !== 'task') throw new Error('Expected a task.');
  expect(task.state).toBe('working');
  expect(await remote.cancel(task.id)).toMatchObject({ state: 'canceled' });
  await stopped.promise;
  expect(await remote.get(task.id)).toMatchObject({ text: '', state: 'canceled' });
});

it('requires valid credentials and hides application errors', async () => {
  let runs = 0;
  const { connect, origin } = await serve(() => {
    runs++;
    throw new Error('private detail');
  });
  const publicCard = await connectA2A(origin);
  expect(publicCard.skills).toEqual([
    { id: 'chat', name: 'Local assistant', description: 'Replies to a test message' },
  ]);
  await expect(publicCard.send('hello')).rejects.toThrow(/401|unauthorized/iu);
  expect(runs).toBe(0);
  const remote = await connect();
  const reply = await remote.send('hello');
  expect(reply).toMatchObject({ kind: 'task', state: 'failed', text: '' });
  expect(JSON.stringify(reply)).not.toContain('private detail');
  expect(runs).toBe(1);
});

it('uses the local tool contract and requests permission before every disclosure', async () => {
  const sent: string[] = [];
  const { connect } = await serve((text) => {
    sent.push(text);
    return 'reviewed';
  });
  const remote = await connect('first', '/a2a/rest');
  const tool = createA2ATool(remote, {
    name: 'ask_reviewer',
    description: 'Review public text.',
    approve: (text) => text === 'public',
  });
  expect(tool.getName()).toBe('ask_reviewer');
  expect(await tool.execute({ text: 'private' })).toMatchObject({ success: false });
  expect(await tool.execute({ text: 'public' })).toMatchObject({
    success: true,
    data: { text: 'reviewed' },
  });
  expect(sent).toEqual(['public']);
});
