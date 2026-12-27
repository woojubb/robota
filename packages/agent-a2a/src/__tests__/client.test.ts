import { expect, it, vi } from 'vitest';

import { connectA2A } from '../index.js';
import { createA2ATool } from '../tool.js';

const origin = 'https://agent.example';
const endpoint = origin + '/tasks';
const card = {
  name: 'Editor',
  description: 'Checks spelling.',
  version: '1.0.0',
  capabilities: {},
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  supportedInterfaces: [{ url: endpoint, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
  skills: [{ id: 'check', name: 'Check', description: 'Check spelling.', tags: ['text'] }],
};

it('sends a standard request to an independent peer and preserves a direct message', async () => {
  const requests: Request[] = [];
  const service: typeof fetch = async (url, init) => {
    const request = new Request(url, init);
    requests.push(request);
    expect(request.headers.get('A2A-Version')).toBe('1.0');
    expect(request.redirect).toBe('error');
    expect(request.credentials).toBe('omit');
    if (request.method === 'GET') {
      expect(request.url).toBe(origin + '/.well-known/agent-card.json');
      expect(request.headers.has('Authorization')).toBe(false);
      return Response.json(card);
    }
    expect(request.url).toBe(endpoint);
    expect(request.headers.get('Authorization')).toBe('Bearer test-only');
    const body: unknown = await request.json();
    expect(body).toMatchObject({
      jsonrpc: '2.0',
      method: 'SendMessage',
      params: {
        message: {
          role: 'ROLE_USER',
          messageId: 'mine',
          contextId: 'room',
          taskId: 'open',
          parts: [{ text: 'hi' }],
        },
        configuration: { acceptedOutputModes: ['text/plain'] },
      },
    });
    if (!body || typeof body !== 'object' || !('id' in body)) throw new Error('Missing ID.');
    return Response.json({
      jsonrpc: '2.0',
      id: body.id,
      result: {
        message: {
          messageId: 'theirs',
          contextId: 'room',
          role: 'ROLE_AGENT',
          parts: [{ text: 'he' }, { text: 'llo' }],
        },
      },
    });
  };
  const agent = await connectA2A(origin, {
    fetch: service,
    auth: { endpoint, token: () => 'test-only' },
  });
  expect(await agent.send('hi', { messageId: 'mine', contextId: 'room', taskId: 'open' })).toEqual({
    kind: 'message',
    messageId: 'theirs',
    contextId: 'room',
    text: 'hello',
  });
  await expect(agent.stream('hi')[Symbol.asyncIterator]().next()).rejects.toThrow(/streaming/u);
  expect(requests).toHaveLength(2);
});

it.each([
  ['https://elsewhere.example/tasks', '1.0'],
  [origin + '/other', '1.0'],
  [endpoint, '0.3'],
  ['https://name@agent.example/tasks', '1.0'],
])(
  'does not disclose credentials to an unapproved interface %s (%s)',
  async (url, protocolVersion) => {
    const token = vi.fn(() => 'test-only');
    await expect(
      connectA2A(origin, {
        auth: { endpoint, token },
        fetch: async () =>
          Response.json({
            ...card,
            supportedInterfaces: [{ url, protocolVersion, protocolBinding: 'JSONRPC' }],
          }),
      }),
    ).rejects.toThrow();
    expect(token).not.toHaveBeenCalled();
  },
);

it('rejects untrusted discovery, mandatory extensions and insecure origins', async () => {
  const service = vi.fn(async () =>
    Response.json({
      ...card,
      capabilities: { extensions: [{ uri: 'https://example.com/ext', required: true }] },
    }),
  );
  await expect(connectA2A(origin, { fetch: service, cardPath: '//other.example' })).rejects.toThrow(
    /origin/u,
  );
  await expect(connectA2A('http://agent.example', { fetch: service })).rejects.toThrow(/HTTPS/u);
  expect(service).not.toHaveBeenCalled();
  await expect(connectA2A(origin, { fetch: service })).rejects.toThrow(/extension/u);
});

it('forwards a canceled request without retrying the send', async () => {
  const controller = new AbortController();
  let calls = 0;
  const agent = await connectA2A(origin, {
    fetch: async (_input, init) => {
      if (!init?.body) return Response.json(card);
      calls++;
      controller.abort();
      init.signal?.throwIfAborted();
      throw new Error('Expected a signal.');
    },
  });
  await expect(agent.send('test', { signal: controller.signal })).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(calls).toBe(1);
});

it('keeps pending tasks distinct from finished answers and hides transport error details from the model', async () => {
  const tool = createA2ATool(
    {
      async send(text) {
        if (text === 'fail') throw new Error('sensitive response body');
        return {
          kind: 'task',
          id: 't',
          contextId: 'c',
          state: 'input-required',
          text: 'Which day?',
        };
      },
    },
    { name: 'ask_other', description: 'Ask for public information.', approve: () => true },
  );
  expect(await tool.execute({ text: 'ask' })).toMatchObject({
    success: false,
    data: { id: 't', state: 'input-required' },
  });
  expect(await tool.execute({ text: 'fail' })).toEqual({
    success: false,
    error: 'A2A request failed.',
  });
});
