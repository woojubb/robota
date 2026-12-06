import { describe, expect, it } from 'vitest';

import { MAX_MESSAGE_CHARS } from './agent.js';
import {
  createPlatform,
  PlatformError,
  type IPlatform,
  type IPlatformRun,
  type IToolCall,
} from './platform.js';
import { serveMcp } from './mcp.js';
import { CATALOG_TOOLS, ORDER_TOOLS, RETURN_WINDOW_DAYS, runTool } from './shop.js';
import { createApp, memoryReturns } from './worker.js';

const ORIGIN = 'https://shop.example';
const TODAY = new Date('2026-12-07T09:00:00.000Z');
const RUN_ID = '3d0b8f5e-2f3a-4c7e-9a51-8b6d0c1e2f34';

/** A platform stand-in: runs by id, answers recorded, and a hook to make a run ask for tools. */
function standIn() {
  const runs = new Map<string, IPlatformRun>();
  const bodies = new Map<string, unknown>();
  const answers: { id: string; actionId: string; answer: unknown }[] = [];
  let refusal: PlatformError | undefined;
  const platform: IPlatform = {
    async putRun(id, body) {
      if (refusal) throw refusal;
      const seen = runs.get(id);
      if (seen) return seen;
      bodies.set(id, body);
      const run: IPlatformRun = { id, status: 'queued', createdAt: TODAY.toISOString() };
      runs.set(id, run);
      return run;
    },
    async getRun(id) {
      const run = runs.get(id);
      if (!run) throw new PlatformError('not_found', 404, 'no run');
      return run;
    },
    async answerRun(id, actionId, answer) {
      const run = runs.get(id);
      if (!run || run.status !== 'requires_action' || run.action?.id !== actionId)
        throw new PlatformError('run_conflict', 409, 'not waiting');
      answers.push({ id, actionId, answer });
      const { action: _action, ...rest } = run;
      const next: IPlatformRun = { ...rest, status: 'queued' };
      runs.set(id, next);
      return next;
    },
    async cancelRun(id) {
      const run = runs.get(id);
      if (!run) throw new PlatformError('not_found', 404, 'no run');
      const next: IPlatformRun = { ...run, status: 'cancelled' };
      runs.set(id, next);
      return next;
    },
    async usage() {
      return { day: '2026-12-07', dailyUnitLimit: 400_000, capabilities: {} };
    },
  };
  return {
    platform,
    bodies,
    answers,
    ask(id: string, calls: IToolCall[], actionId = 'act_1') {
      const run = runs.get(id);
      if (run)
        runs.set(id, {
          ...run,
          status: 'requires_action',
          action: {
            id: actionId,
            request: { toolCalls: calls },
            expiresAt: '2026-12-07T09:15:00.000Z',
          },
          steps: calls.map((call) => ({ type: 'tool_call', ...call })),
        });
    },
    finish(id: string, output: string) {
      const run = runs.get(id);
      if (run)
        runs.set(id, {
          ...run,
          status: 'succeeded',
          result: { output },
          usage: { units: 900, status: 'reported' },
        });
    },
    refuse(error: PlatformError | undefined) {
      refusal = error;
    },
    /** The next answer fails on the way, as a network error would. */
    dropNextAnswer() {
      const answer = platform.answerRun;
      platform.answerRun = async () => {
        platform.answerRun = answer;
        throw new Error('network');
      };
    },
  };
}

function app(platform: IPlatform, extra: Partial<Parameters<typeof createApp>[0]> = {}) {
  let n = 0;
  return createApp({
    platform,
    returns: memoryReturns(),
    now: () => TODAY,
    newId: () => `T${(n += 1)}`,
    log: () => undefined,
    ...extra,
  });
}

function page(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      'sec-fetch-site': 'same-origin',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
}

async function read(response: Response) {
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

const tools = { today: TODAY, returns: memoryReturns(), newId: () => 'X1' };

describe('the shop tools', () => {
  it('searches the catalog by words, color and price', async () => {
    const blue = await runTool('search_products', { query: 'mugs', color: 'blue' }, tools);
    expect(blue).toEqual({
      ok: true,
      output: {
        products: [
          { sku: 'MUG-CLASSIC-BLUE', name: 'Classic Mug', color: 'blue', price: 18, inStock: true },
        ],
      },
    });
    const cheap = await runTool('search_products', { maxPrice: 17 }, tools);
    expect(cheap.ok && (cheap.output as { products: unknown[] }).products).toHaveLength(1);
  });

  it('tells stock and when a sold-out product comes back', async () => {
    expect(await runTool('get_product', { sku: 'vase-bud-ash' }, tools)).toMatchObject({
      ok: true,
      output: { inStock: false, stock: 0, restock: '2027-01-05' },
    });
    expect(await runTool('get_product', { sku: 'NOPE' }, tools)).toEqual({
      ok: false,
      error: 'No product with that SKU.',
    });
  });

  it('shows an order only with its matching email, and never the email itself', async () => {
    const found = await runTool(
      'lookup_order',
      { orderNumber: '#1042', email: 'MINA@example.com ' },
      tools,
    );
    expect(found).toMatchObject({
      ok: true,
      output: { orderNumber: '1042', status: 'shipped', tracking: 'PP-77120458' },
    });
    expect(JSON.stringify(found)).not.toContain('mina@');
    for (const args of [
      { orderNumber: '1042', email: 'jun@example.com' },
      { orderNumber: '1042' },
      {},
    ]) {
      expect(await runTool('lookup_order', args, tools)).toEqual({
        ok: false,
        error: 'No order with that number for that email.',
      });
    }
  });

  it('starts a return once, only inside the window, for items the order has', async () => {
    const store = memoryReturns();
    const context = { today: TODAY, returns: store, newId: () => 'AB12' };
    const ok = {
      orderNumber: '1013',
      email: 'alex@example.com',
      sku: 'BOWL-NOODLE-INDIGO',
      quantity: 1,
      reason: 'chipped',
    };
    expect(await runTool('start_return', ok, context)).toEqual({
      ok: true,
      output: {
        status: 'created',
        approvedByCustomer: true,
        returnId: 'RMA-AB12',
        refund: 24,
        labelSentTo: 'a***@example.com',
        refundTiming: 'within 5 business days after the item arrives',
      },
    });
    expect(await runTool('start_return', ok, context)).toEqual({
      ok: false,
      error: 'A return for this item already exists: RMA-AB12.',
    });
    expect(await runTool('start_return', { ...ok, quantity: 3 }, context)).toMatchObject({
      ok: false,
    });
    expect(
      await runTool('start_return', { ...ok, orderNumber: '0998', sku: 'VASE-BUD-ASH' }, context),
    ).toEqual({
      ok: false,
      error: `The ${RETURN_WINDOW_DAYS}-day return window for this order has ended.`,
    });
    expect(
      await runTool(
        'start_return',
        { ...ok, orderNumber: '1042', email: 'mina@example.com', sku: 'MUG-CLASSIC-RED' },
        context,
      ),
    ).toEqual({ ok: false, error: 'Only delivered orders can be returned.' });
  });
});

describe('support agent worker', () => {
  it('starts an agent run with the instructions and tools, continuing the conversation', async () => {
    const shop = standIn();
    const handle = app(shop.platform);
    const { status, body } = await read(
      await handle(
        page('POST', '/api/chat', { id: RUN_ID, message: 'Hi', previousRunId: 'prev-run-0001' }),
      ),
    );
    expect(status).toBe(202);
    expect(body).toMatchObject({ id: RUN_ID, status: 'queued', steps: [] });
    const sent = shop.bodies.get(RUN_ID) as {
      capability: string;
      request: Record<string, unknown>;
      previousRunId: string;
    };
    expect(sent.capability).toBe('agent.run@1');
    expect(sent.previousRunId).toBe('prev-run-0001');
    expect(sent.request).toMatchObject({
      input: 'Hi',
      tools: ORDER_TOOLS,
      connections: ['catalog'],
      maxModelCalls: 8,
    });
    // The MCP token lives in the project's connection, never in a request.
    expect(JSON.stringify(sent.request)).not.toContain('Bearer');
    expect(sent.request.mcpServers).toBeUndefined();
    expect(String(sent.request.instructions)).toContain('Today is 2026-12-07');
  });

  it('refuses what the page would never send', async () => {
    const handle = app(standIn().platform);
    for (const body of [
      'not json',
      { id: 'short', message: 'Hi' },
      { id: RUN_ID, message: '  ' },
      { id: RUN_ID, message: 'x'.repeat(MAX_MESSAGE_CHARS + 1) },
      { id: RUN_ID, message: 'Hi', previousRunId: 'bad id!' },
      { id: RUN_ID, message: 'Hi', tools: [] },
    ]) {
      const reply = await read(await handle(page('POST', '/api/chat', body)));
      expect(reply.status, JSON.stringify(body).slice(0, 50)).toBe(400);
    }
  });

  it('runs reading tools as soon as the agent asks and hands the results back', async () => {
    const shop = standIn();
    const handle = app(shop.platform);
    await handle(page('POST', '/api/chat', { id: RUN_ID, message: 'Blue mug?' }));
    shop.ask(RUN_ID, [
      { id: 'c1', name: 'search_products', arguments: { query: 'mug', color: 'blue' } },
      { id: 'c2', name: 'get_policy', arguments: { topic: 'shipping' } },
    ]);
    const { body } = await read(await handle(page('GET', `/api/runs/${RUN_ID}?wait=4`)));
    expect(body.status).toBe('queued');
    expect(body.approval).toBeUndefined();
    const answer = shop.answers[0]?.answer as {
      toolResults: { toolCallId: string; output: any; isError?: boolean }[];
    };
    expect(answer.toolResults.map((result) => result.toolCallId)).toEqual(['c1', 'c2']);
    expect(answer.toolResults[0]?.output.products[0].sku).toBe('MUG-CLASSIC-BLUE');
    expect(answer.toolResults[1]?.output.topic).toBe('shipping');
  });

  it('holds a change for the customer’s approval, then runs it once approved', async () => {
    const shop = standIn();
    const handle = app(shop.platform);
    await handle(page('POST', '/api/chat', { id: RUN_ID, message: 'Return a bowl' }));
    const call = {
      id: 'c9',
      name: 'start_return',
      arguments: {
        orderNumber: '1013',
        email: 'alex@example.com',
        sku: 'BOWL-NOODLE-INDIGO',
        quantity: 1,
        reason: 'chipped',
      },
    };
    shop.ask(RUN_ID, [call, { id: 'c10', name: 'get_policy', arguments: { topic: 'returns' } }]);
    const held = await read(await handle(page('GET', `/api/runs/${RUN_ID}`)));
    expect(held.body.status).toBe('requires_action');
    expect(held.body.approval).toEqual({
      actionId: 'act_1',
      expiresAt: '2026-12-07T09:15:00.000Z',
      calls: [
        {
          id: 'c9',
          summary:
            'Return 1 × indigo Noodle Bowl from order 1013 for a $24 refund. Reason: chipped.',
        },
      ],
    });
    expect(shop.answers).toHaveLength(0);

    const stale = await read(
      await handle(
        page('POST', `/api/runs/${RUN_ID}/approve`, { actionId: 'act_0', approve: true }),
      ),
    );
    expect(stale.status).toBe(409);
    const approved = await read(
      await handle(
        page('POST', `/api/runs/${RUN_ID}/approve`, { actionId: 'act_1', approve: true }),
      ),
    );
    expect(approved.body.status).toBe('queued');
    const answer = shop.answers[0]?.answer as { toolResults: { output: any }[] };
    expect(answer.toolResults[0]?.output).toMatchObject({ returnId: 'RMA-T1', refund: 24 });
    expect(answer.toolResults[1]?.output.topic).toBe('returns');
  });

  it('gives an approved change the same answer when its first answer never reached the platform', async () => {
    const shop = standIn();
    const returns = memoryReturns();
    const handle = app(shop.platform, { returns });
    await handle(page('POST', '/api/chat', { id: RUN_ID, message: 'Return a bowl' }));
    shop.ask(RUN_ID, [
      {
        id: 'c9',
        name: 'start_return',
        arguments: {
          orderNumber: '1013',
          email: 'alex@example.com',
          sku: 'BOWL-NOODLE-INDIGO',
          quantity: 1,
          reason: 'chipped',
        },
      },
    ]);
    shop.dropNextAnswer();
    const approve = () =>
      handle(page('POST', `/api/runs/${RUN_ID}/approve`, { actionId: 'act_1', approve: true }));
    expect((await approve()).status).toBeGreaterThanOrEqual(500);
    expect((await approve()).status).toBe(200);
    const answer = shop.answers[0]?.answer as { toolResults: { output: any; isError?: boolean }[] };
    expect(answer.toolResults[0]).toMatchObject({
      output: { status: 'created', returnId: 'RMA-T1' },
    });
    expect(answer.toolResults[0]?.isError).toBeUndefined();
  });

  it('answers a declined change as declined, without running it', async () => {
    const shop = standIn();
    const returns = memoryReturns();
    const handle = app(shop.platform, { returns });
    await handle(page('POST', '/api/chat', { id: RUN_ID, message: 'Return a bowl' }));
    shop.ask(RUN_ID, [
      {
        id: 'c9',
        name: 'start_return',
        arguments: {
          orderNumber: '1013',
          email: 'alex@example.com',
          sku: 'BOWL-NOODLE-INDIGO',
          quantity: 1,
          reason: 'x',
        },
      },
    ]);
    await handle(
      page('POST', `/api/runs/${RUN_ID}/approve`, { actionId: 'act_1', approve: false }),
    );
    expect(shop.answers[0]?.answer).toEqual({
      toolResults: [
        {
          toolCallId: 'c9',
          output: 'The customer declined this on the page. Nothing was changed.',
          isError: true,
        },
      ],
    });
    expect(await returns.get('1013', 'BOWL-NOODLE-INDIGO')).toBeUndefined();
  });

  it('refuses approvals and cancels from other sites', async () => {
    const shop = standIn();
    const handle = app(shop.platform);
    await handle(page('POST', '/api/chat', { id: RUN_ID, message: 'Hi' }));
    const cross = { 'sec-fetch-site': 'cross-site' };
    expect(
      (await handle(page('POST', '/api/chat', { id: RUN_ID, message: 'Hi' }, cross))).status,
    ).toBe(403);
    expect(
      (
        await handle(
          page('POST', `/api/runs/${RUN_ID}/approve`, { actionId: 'a', approve: true }, cross),
        )
      ).status,
    ).toBe(403);
    expect(
      (await handle(page('POST', `/api/runs/${RUN_ID}/cancel`, undefined, cross))).status,
    ).toBe(403);
  });

  it('shows the answer, the tokens and friendly errors', async () => {
    const shop = standIn();
    const handle = app(shop.platform);
    await handle(page('POST', '/api/chat', { id: RUN_ID, message: 'Hi' }));
    shop.finish(RUN_ID, 'Hello!');
    expect((await read(await handle(page('GET', `/api/runs/${RUN_ID}`)))).body).toMatchObject({
      status: 'succeeded',
      output: 'Hello!',
      tokens: 900,
    });
    shop.refuse(
      new PlatformError(
        'invalid_request',
        400,
        'previousRunId: only a succeeded run can be continued',
      ),
    );
    const stale = await read(
      await handle(
        page('POST', '/api/chat', {
          id: 'run-other-01',
          message: 'Hi',
          previousRunId: 'prev-run-0001',
        }),
      ),
    );
    expect(stale).toMatchObject({
      status: 409,
      body: { error: { message: 'This conversation cannot be continued. Start a new one.' } },
    });
    shop.refuse(new PlatformError('quota_exceeded', 429, 'Too many runs'));
    expect(
      (await read(await handle(page('POST', '/api/chat', { id: 'run-other-02', message: 'Hi' }))))
        .body.error.code,
    ).toBe('busy');
  });

  it('limits messages per visitor at the edge', async () => {
    let allowed = 1;
    const limiter = { limit: async () => ({ success: allowed-- > 0 }) } as unknown as RateLimit;
    const handle = app(standIn().platform, { limiter });
    expect((await handle(page('POST', '/api/chat', { id: RUN_ID, message: 'Hi' }))).status).toBe(
      202,
    );
    expect(
      (await read(await handle(page('POST', '/api/chat', { id: 'run-second-1', message: 'Hi' }))))
        .body.error.code,
    ).toBe('rate_limited');
  });

  it('answers unknown paths and malformed ids with 404', async () => {
    const handle = app(standIn().platform);
    expect((await handle(page('GET', '/api/nothing'))).status).toBe(404);
    expect((await handle(page('GET', '/api/runs/%E0%A4%A'))).status).toBe(404);
    expect((await handle(page('GET', '/api/runs/x'))).status).toBe(404);
  });
});

describe('the shop MCP server', () => {
  const token = 'mcp-token-for-tests';
  const rpc = (body: unknown, auth = `Bearer ${token}`) =>
    serveMcp(
      new Request('https://shop.example/mcp', {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { token, today: TODAY, returns: memoryReturns() },
    );

  it('answers only a client presenting the token', async () => {
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'Bearer wrong')).status).toBe(401);
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, '')).status).toBe(401);
  });

  it('initializes, lists the catalog tools only, and calls them', async () => {
    const init = (await (
      await rpc({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' },
      })
    ).json()) as {
      result: { protocolVersion: string; capabilities: unknown; serverInfo: { name: string } };
    };
    expect(init.result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'kiln-catalog' },
    });
    expect((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    const list = (await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()) as {
      result: { tools: { name: string }[] };
    };
    expect(list.result.tools.map((tool) => tool.name)).toEqual(
      CATALOG_TOOLS.map((tool) => tool.name),
    );
    const call = (await (
      await rpc({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_product', arguments: { sku: 'MUG-CLASSIC-BLUE' } },
      })
    ).json()) as { result: { isError: boolean; structuredContent: { stock: number } } };
    expect(call.result).toMatchObject({ isError: false, structuredContent: { stock: 7 } });
  });

  it('refuses order tools and unknown methods', async () => {
    const order = (await (
      await rpc({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'lookup_order', arguments: {} },
      })
    ).json()) as { error: { code: number } };
    expect(order.error.code).toBe(-32602);
    const unknown = (await (
      await rpc({ jsonrpc: '2.0', id: 5, method: 'resources/list' })
    ).json()) as {
      error: { code: number };
    };
    expect(unknown.error.code).toBe(-32601);
  });
});

describe('platform client', () => {
  it('speaks the public contract, including the answer route', async () => {
    const seen: string[] = [];
    const platform = createPlatform({
      baseUrl: 'https://api.example',
      key: 'rk_test',
      fetch: async (input, init) => {
        seen.push(
          `${init?.method} ${String(input)} ${new Headers(init?.headers).get('authorization')} ${init?.body ?? ''}`,
        );
        return Response.json({ id: RUN_ID, status: 'queued', createdAt: 'now' });
      },
    });
    await platform.putRun(RUN_ID, {
      capability: 'agent.run@1',
      request: {},
      previousRunId: 'prev-run-0001',
    });
    await platform.getRun(RUN_ID, 4);
    await platform.answerRun(RUN_ID, 'act_1', { toolResults: [] });
    expect(seen).toEqual([
      `PUT https://api.example/v1/runs/${RUN_ID} Bearer rk_test {"capability":"agent.run@1","request":{},"previousRunId":"prev-run-0001"}`,
      `GET https://api.example/v1/runs/${RUN_ID}?wait=4 Bearer rk_test `,
      `POST https://api.example/v1/runs/${RUN_ID}/answer Bearer rk_test {"actionId":"act_1","answer":{"toolResults":[]}}`,
    ]);
  });
});
