import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { createCappedChatRelay, model } from '../harness/cli-replay-live.mjs';
import { runCappedCliSmoke } from '../harness/cli-replay-smoke.mjs';

const upstreamKey = 'synthetic-upstream-scope';
const relayKey = 'synthetic-local-scope';
const id = 'gen-synthetic-exact';
const contract = {
  endpoint: 'https://openrouter.ai/api/v1/chat/completions',
  provider: 'deepinfra/turbo',
  model,
  validUntil: new Date(Date.now() + 600_000).toISOString(),
  sharedCapacityOnly: true,
  evidence: {
    limits: 'https://openrouter.ai/limits',
    pricing: 'https://openrouter.ai/pricing',
    routing: 'https://openrouter.ai/routing',
  },
};
const prompt = {
  model,
  max_tokens: 16,
  stream: true,
  messages: [{ role: 'user', content: 'Synthetic private prompt' }],
};

let scratch;
let tls;

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'capped-chat-fixture-'));
  const key = join(scratch, 'key.pem');
  const cert = join(scratch, 'cert.pem');
  const config = join(scratch, 'openssl.cnf');
  writeFileSync(
    config,
    '[req]\ndistinguished_name = dn\nx509_extensions = ext\n' +
      'prompt = no\n[dn]\nCN = 127.0.0.1\n[ext]\nsubjectAltName = IP:127.0.0.1\n',
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-config',
      config,
      '-out',
      cert,
      '-keyout',
      key,
    ],
    { stdio: 'ignore' },
  );
  tls = { key: readFileSync(key), cert: readFileSync(cert) };
});
afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const address = async (server) => {
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  return '127.0.0.1:' + server.address().port;
};
const close = (server) =>
  new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });

async function withUpstream(run, options = {}) {
  const requests = [];
  const chargeUsd = options.chargeUsd ?? 0.0000016;
  const upstream = createServer(tls, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    requests.push({
      method: req.method,
      url: req.url,
      body,
      authorization: req.headers.authorization,
    });
    if (req.method === 'GET') {
      if (options.receiptRedirect) return res.writeHead(307, { location: '/away' }).end();
      if (options.receiptNotFound || (options.delayed && requests.length === 2))
        return res.writeHead(404).end();
      return res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          data: {
            id,
            model,
            provider_name: 'DeepInfra',
            is_byok: false,
            cancelled: false,
            streamed: true,
            native_tokens_prompt: 10,
            native_tokens_completion: 2,
            total_cost: chargeUsd,
            ...options.receipt,
          },
        }),
      );
    }
    if (options.redirect) return res.writeHead(307, { location: '/away' }).end();
    const frame = (choices, usage) =>
      'data: ' +
      JSON.stringify({
        id,
        model: options.streamModel ?? model,
        choices,
        usage,
        object: 'chat.completion.chunk',
      }) +
      '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end(
      ': OPENROUTER PROCESSING\n\n' +
        frame([
          {
            index: 0,
            delta: { role: 'assistant', content: options.reply ?? 'CAPPED_SMOKE_OK' },
            finish_reason: null,
          },
        ]) +
        frame([{ index: 0, delta: {}, finish_reason: 'stop' }]) +
        (options.noUsage
          ? ''
          : frame([], {
              prompt_tokens: 10,
              completion_tokens: 2,
              total_tokens: 12,
              cost: chargeUsd,
            })) +
        'data: [DONE]\n\n',
    );
  });
  try {
    const fixture = {
      endpoint: 'https://' + (await address(upstream)) + '/api/v1/chat/completions',
      ca: tls.cert,
    };
    await run(fixture, requests);
  } finally {
    await close(upstream);
  }
}

async function withRelay(run, options) {
  await withUpstream(async (fixture, requests) => {
    const { server, snapshot } = createCappedChatRelay({
      contract,
      credential: upstreamKey,
      relayCredential: relayKey,
      fixture,
    });
    try {
      const endpoint = 'http://' + (await address(server)) + '/v1/chat/completions';
      const submit = (data = prompt, headers = {}, url = endpoint) =>
        fetch(url, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + relayKey, ...headers },
          body: typeof data === 'string' ? data : JSON.stringify(data),
          signal: AbortSignal.timeout(7_000),
        });
      await run({ submit, requests, snapshot });
    } finally {
      await close(server);
    }
  }, options);
}

it('limits the outgoing request and reconciles the one POST with a bounded generation lookup', async () => {
  await withRelay(
    async ({ submit, requests, snapshot }) => {
      const malformed = [
        [prompt, { authorization: 'Bearer ' + upstreamKey }],
        [prompt, { 'x-stainless-retry-count': '1' }],
        [{ ...prompt, plugins: [{ id: 'web' }] }],
        [{ ...prompt, tools: [{ type: 'web_search' }] }],
        [
          JSON.stringify({ ...prompt, messages: [{ role: 'user', content: relayKey }] }).replace(
            relayKey,
            '\\u0073' + relayKey.slice(1),
          ),
        ],
      ];
      for (const input of malformed) {
        const refusal = await submit(...input);
        expect(refusal.status).toBe(400);
        expect(await refusal.text()).not.toMatch(/synthetic-(?:upstream|local)-scope/);
      }
      expect(requests).toHaveLength(0);

      const response = await submit({
        ...prompt,
        tools: [{ type: 'function', function: { name: 'localOnly' } }],
      });
      expect(response.status).toBe(200);
      const content = await response.text();
      expect(content).toContain('CAPPED_SMOKE_OK');
      expect(content).not.toContain('"cost"');
      expect((await submit()).status).toBe(400);
      expect(requests.map(({ method, url }) => [method, url])).toEqual([
        ['POST', '/api/v1/chat/completions'],
        ['GET', '/api/v1/generation?id=' + id],
        ['GET', '/api/v1/generation?id=' + id],
      ]);
      expect(
        requests.every(
          ({ authorization, body }) =>
            authorization === 'Bearer ' + upstreamKey &&
            !body.includes(upstreamKey) &&
            !body.includes(relayKey),
        ),
      ).toBe(true);
      expect(JSON.parse(requests[0].body)).toEqual({
        ...prompt,
        stream_options: { include_usage: true },
        provider: {
          only: ['deepinfra/turbo'],
          allow_fallbacks: false,
          require_parameters: true,
          max_price: { prompt: 0.1, completion: 0.32, request: 0 },
        },
      });
      const audit = snapshot();
      expect(audit).toMatchObject({
        ceilingNanoUsd: 18_350_080,
        attempts: [{ status: 'reported', billedNanoUsd: 1_600, promptTokens: 10, outputTokens: 2 }],
      });
      expect(JSON.stringify(audit)).not.toMatch(
        /gen-synthetic-exact|synthetic-(?:upstream|local)-scope|CAPPED_SMOKE_OK/,
      );
    },
    { delayed: true },
  );
});

it.each([
  ['different generation', { receipt: { id: 'gen-another' } }],
  ['wrong stream model', { streamModel: 'malformed' }],
  ['missing terminal usage', { noUsage: true }],
  ['receipt that never becomes visible', { receiptNotFound: true }],
  ['different model', { receipt: { model: 'malformed' } }],
  ['different provider', { receipt: { provider_name: 'other' } }],
  ['BYOK receipt', { receipt: { is_byok: true } }],
  ['disagreeing native tokens', { receipt: { native_tokens_prompt: 9 } }],
  ['disagreeing debit', { receipt: { total_cost: 0.000001 } }],
  ['above the per-token envelope', { chargeUsd: 0.001 }],
  ['sub-nanoUSD charge', { chargeUsd: 0.0000000001 }],
  ['redirected POST', { redirect: true }],
  ['redirected lookup', { receiptRedirect: true }],
  ['response credential', { reply: upstreamKey }],
])('retains its reservation and refuses %s without retrying the POST', async (_case, options) => {
  await withRelay(async ({ submit, requests, snapshot }) => {
    const response = await submit();
    expect(response.status).toBe(400);
    expect(await response.text()).not.toMatch(/synthetic-upstream-scope|CAPPED_SMOKE_OK/);
    expect((await submit()).status).toBe(400);
    expect(requests.filter(({ method }) => method === 'POST')).toHaveLength(1);
    if (options.receiptNotFound) {
      expect(requests.filter(({ method }) => method === 'GET')).toHaveLength(3);
    }
    expect(requests.every(({ url }) => url !== '/away')).toBe(true);
    expect(snapshot()).toMatchObject({ reservedNanoUsd: 13_112_320, attempts: [{ attempt: 1 }] });
  }, options);
});

it('preserves a reconciled zero charge', async () => {
  await withRelay(
    async ({ submit, snapshot }) => {
      expect((await submit()).status).toBe(200);
      expect(snapshot().attempts).toMatchObject([{ status: 'reported', billedNanoUsd: 0 }]);
    },
    { chargeUsd: 0 },
  );
});

it.runIf(process.env.ROBOTA_CAPPED_SOURCE_PROOF === '1')(
  'runs a source CLI prompt and local cost command through the reconciled loopback route',
  async () => {
    const workspace = join(scratch, 'source');
    mkdirSync(workspace);
    vi.stubEnv('TMPDIR', workspace);
    try {
      await withUpstream(async (fixture, requests) => {
        const report = await runCappedCliSmoke({ contract, credential: upstreamKey, fixture });
        expect(report).toMatchObject({
          attempts: 1,
          ceilingNanoUsd: 18_350_080,
          reservedNanoUsd: 13_127_680,
          inputTokens: 10,
          outputTokens: 2,
          billedNanoUsd: 1_600,
        });
        expect(requests.map(({ method }) => method)).toEqual(['POST', 'GET']);
        expect(readdirSync(workspace)).toEqual([]);
      });
    } finally {
      vi.unstubAllEnvs();
    }
  },
  30_000,
);
