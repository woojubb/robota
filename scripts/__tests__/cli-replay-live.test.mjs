import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { expect, it, vi } from 'vitest';

const entry = fileURLToPath(new URL('../harness/cli-replay-live.mjs', import.meta.url));
const model = 'synthetic-model-v1';
const canary = 'synthetic-request-auth-canary';
const escapedCanary = '\\u0073' + canary.slice(1);
const requestBody = {
  model,
  max_tokens: 10,
  stream: true,
  messages: [{ role: 'user', content: 'synthetic private prompt' }],
};
const frames = [
  {
    type: 'message_start',
    message: { model, usage: { output_tokens: 0 } },
  },
  {
    type: 'content_block_delta',
    delta: { type: 'text_delta', text: 'synthetic private reply' },
  },
  {
    type: 'message_delta',
    usage: {
      input_tokens: 4,
      output_tokens: 5,
      cache_read_input_tokens: 2,
      cache_creation_input_tokens: 1,
    },
  },
  { type: 'message_stop' },
]
  .map((event) => ['event: ' + event.type, 'data: ' + JSON.stringify(event), '', ''].join('\n'))
  .join('');

it('binds only after explicit opt-in and exact, current HTTPS contract validation', () => {
  const noOptions = spawnSync(process.execPath, [entry], { encoding: 'utf8', timeout: 5_000 });
  expect(noOptions.status).toBe(1);
  expect(noOptions.stdout).toBe('');
});

async function verifyPinnedTransport(status, headers, rejectedReply) {
  const scratch = mkdtempSync(join(tmpdir(), 'capped-wire-proof-'));
  const certificate = join(scratch, 'server.pem');
  const tlsKey = join(scratch, 'server-key.pem');
  const config = join(scratch, 'openssl.cnf');
  const proofContract = join(scratch, 'contract.json');
  let proxy;
  let upstream;
  const received = [];
  const facts = [];

  try {
    writeFileSync(
      config,
      [
        '[req]',
        'distinguished_name = subject',
        'x509_extensions = extensions',
        'prompt = no',
        '[subject]',
        'CN = 127.0.0.1',
        '[extensions]',
        'subjectAltName = IP:127.0.0.1',
      ].join('\n'),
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
        certificate,
        '-keyout',
        tlsKey,
      ],
      { stdio: 'ignore' },
    );
    upstream = createServer(
      { key: readFileSync(tlsKey), cert: readFileSync(certificate) },
      async (req, res) => {
        let body = '';
        for await (const chunk of req) body += String(chunk);
        received.push({ url: req.url, body: JSON.parse(body), headers: req.headers });
        if (received.length === 2) {
          res.writeHead(status, headers).end(rejectedReply);
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' }).end(frames);
      },
    );
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const endpoint = 'https://127.0.0.1:' + upstream.address().port + '/v1/messages';
    const contract = {
      surface: 'messages-sse-text-and-client-tools',
      endpoint,
      model,
      apiVersion: '2023-06-01',
      validUntil: new Date(Date.now() + 60_000).toISOString(),
      evidence: {
        limits: 'https://provider.example/limits',
        pricing: 'https://provider.example/pricing',
        routing: 'https://provider.example/routing',
      },
      maxPromptTokens: 100,
      maxOutputTokens: 10,
      maxPromptNanoUsdPerToken: 50,
      maxOutputNanoUsdPerToken: 100,
    };
    writeFileSync(proofContract, JSON.stringify(contract));
    const args = [
      entry,
      '--live',
      '--endpoint',
      endpoint,
      '--model',
      model,
      '--contract',
      proofContract,
      '--ceiling-nano-usd',
      '18000',
    ];
    const wrongRoute = spawnSync(
      process.execPath,
      [...args, '--endpoint', endpoint.replace('/v1/messages', '/unbounded')],
      { encoding: 'utf8', timeout: 5_000 },
    );
    expect(wrongRoute.status).toBe(1);
    expect(wrongRoute.stdout).toBe('');
    writeFileSync(
      proofContract,
      JSON.stringify({ ...contract, validUntil: new Date(0).toISOString() }),
    );
    const expired = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 5_000 });
    expect(expired.status).toBe(1);
    expect(expired.stdout).toBe('');
    writeFileSync(proofContract, JSON.stringify(contract));

    proxy = spawn(process.execPath, args, {
      cwd: scratch,
      env: {
        HOME: scratch,
        PRODUCT_USER_STATE_DIR: scratch,
        NODE_EXTRA_CA_CERTS: certificate,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const audit = createInterface({ input: proxy.stdout });
    audit.on('line', (line) => facts.push(line));
    await vi.waitFor(() => expect(facts).toHaveLength(1), { timeout: 5_000 });
    const address = JSON.parse(facts[0]).baseUrl;
    const send = (body, headers = {}, route = '/v1/messages') =>
      fetch(address + route, {
        method: 'POST',
        headers: { 'x-api-key': canary, ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(5_000),
      });
    const unsupported = [
      [{ ...requestBody, tools: [{ type: 'web_search', name: 'search' }] }],
      [{ ...requestBody, model: 'unregistered' }],
      [{ ...requestBody, max_tokens: 11 }],
      [requestBody, { 'x-stainless-retry-count': '1' }],
      [requestBody, {}, '/v1/messages/count_tokens'],
      [{ ...requestBody, system: canary }],
      [JSON.stringify({ ...requestBody, system: canary }).replace(canary, escapedCanary)],
    ];
    for (const rejection of unsupported) {
      const response = await send(...rejection);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain(canary);
    }
    expect(received).toHaveLength(0);

    const allowed = await send(requestBody, {
      'anthropic-beta': 'untrusted-beta',
      'anthropic-version': '9999-12-31',
      authorization: 'untrusted-authorization',
    });
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toBe(frames);
    expect(received[0]).toMatchObject({
      url: '/v1/messages',
      body: requestBody,
      headers: { 'anthropic-version': contract.apiVersion, 'x-api-key': canary },
    });
    expect(received[0].headers).not.toHaveProperty('anthropic-beta');
    expect(received[0].headers).not.toHaveProperty('authorization');
    const refused = await send(requestBody);
    expect(refused.status).toBe(400);
    const refusal = await refused.text();
    expect(refusal).not.toContain(canary);
    expect(refusal).not.toContain(escapedCanary);
    expect((await send(requestBody)).status).toBe(400);
    expect(received.map(({ url }) => url)).toEqual(['/v1/messages', '/v1/messages']);
    await vi.waitFor(() => expect(facts.length).toBeGreaterThanOrEqual(4));
    expect(facts.map((line) => JSON.parse(line)).slice(-3)).toEqual([
      {
        attempt: 1,
        status: 'reported',
        maxPromptTokens: 100,
        maxOutputTokens: 10,
        reservedNanoUsd: 6_000,
        promptTokens: 7,
        outputTokens: 5,
        cacheReadTokens: 2,
        cacheWriteTokens: 1,
      },
      {
        attempt: 2,
        status: 'bound-violated',
        maxPromptTokens: 100,
        maxOutputTokens: 10,
        reservedNanoUsd: 6_000,
      },
      { status: 'refused', reason: 'bound-violated' },
    ]);
    const record = facts.join('\n');
    expect(record).not.toContain(canary);
    expect(record).not.toContain('synthetic private prompt');
    expect(record).not.toContain('synthetic private reply');
  } finally {
    if (proxy && proxy.exitCode === null && proxy.signalCode === null) {
      const closed = once(proxy, 'close');
      proxy.kill();
      await closed;
    }
    if (upstream) {
      upstream.closeAllConnections();
      await new Promise((resolve) => upstream.close(resolve));
    }
    rmSync(scratch, { recursive: true, force: true });
  }
}

it.each([
  ['redirect', 307, { location: '/unbounded' }, ''],
  [
    'JSON-escaped response credential',
    200,
    { 'content-type': 'text/event-stream' },
    frames.replace('synthetic private reply', escapedCanary),
  ],
  [
    'missing terminal output usage',
    200,
    { 'content-type': 'text/event-stream' },
    frames.replace('"output_tokens":5,', ''),
  ],
])(
  'retains the reservation and rejects %s at the pinned HTTPS route',
  (_scenario, status, headers, reply) => verifyPinnedTransport(status, headers, reply),
  15_000,
);
