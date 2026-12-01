import { once } from 'node:events';
import { createServer } from 'node:http';

import { expect, it } from 'vitest';

import { createCliReplaySpendGuard } from '../harness/cli-replay-spend.mjs';

const profile = {
  ceilingNanoUsd: 12_000,
  model: 'fixed-model',
  maxPromptTokens: 100,
  maxOutputTokens: 10,
  maxPromptNanoUsdPerToken: 50,
  maxOutputNanoUsdPerToken: 100,
};
const request = { model: profile.model, maxOutputTokens: 10 };

it('reserves before each loopback send, retaining the bound for an aborted attempt', async () => {
  const guard = createCliReplaySpendGuard(profile);
  const received = [];
  const controller = new AbortController();
  let signalReceived;
  const forwarded = new Promise((resolve) => {
    signalReceived = resolve;
  });
  const server = createServer(async (incoming, response) => {
    let body = '';
    for await (const chunk of incoming) body += String(chunk);
    received.push(JSON.parse(body));
    if (received.length === 2) {
      signalReceived();
      return;
    }
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        promptTokens: 10,
        outputTokens: 2,
        cacheReadTokens: 3,
        cacheWriteTokens: 2,
        billedNanoUsd: 300,
        content: 'Fixture response deliberately outside the usage fields.',
      }),
    );
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Missing loopback port.');
    const forward = async ({ model, maxOutputTokens }) => {
      const response = await fetch('http://127.0.0.1:' + address.port, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        body: JSON.stringify({ model, max_tokens: maxOutputTokens }),
      });
      return response.json();
    };

    const first = await guard.attempt(request, forward);
    expect(first).toEqual({
      attempt: 1,
      status: 'reported',
      maxPromptTokens: 100,
      maxOutputTokens: 10,
      reservedNanoUsd: 6_000,
      promptTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
      billedNanoUsd: 300,
    });

    const pending = guard.attempt(request, forward);
    await Promise.race([
      forwarded,
      pending.then(() => {
        throw new Error('The second request finished before reaching the loopback provider.');
      }),
    ]);
    expect(guard.snapshot()).toMatchObject({
      reservedNanoUsd: 12_000,
      attempts: [first, { status: 'pending' }],
    });
    expect(await guard.attempt(request, forward)).toEqual({
      status: 'refused',
      reason: 'ceiling-reached',
    });
    controller.abort(new DOMException('Loopback deadline reached.', 'TimeoutError'));
    expect(await pending).toEqual({
      attempt: 2,
      status: 'unknown',
      maxPromptTokens: 100,
      maxOutputTokens: 10,
      reservedNanoUsd: 6_000,
    });
    expect(await guard.attempt(request, forward)).toEqual({
      status: 'refused',
      reason: 'ceiling-reached',
    });
    expect(received).toEqual([
      { model: profile.model, max_tokens: 10 },
      { model: profile.model, max_tokens: 10 },
    ]);
  } finally {
    controller.abort();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

it('refuses missing rates, unsafe arithmetic and unbounded requests before forwarding', async () => {
  expect(() =>
    createCliReplaySpendGuard({ ...profile, maxPromptNanoUsdPerToken: undefined }),
  ).toThrow();
  expect(() =>
    createCliReplaySpendGuard({ ...profile, maxPromptTokens: Number.MAX_SAFE_INTEGER }),
  ).toThrow();
  const guard = createCliReplaySpendGuard(profile);
  const cannotSend = () => {
    throw new Error('The request must not be forwarded.');
  };
  for (const invalid of [
    { ...request, model: 'unregistered-model' },
    { ...request, maxOutputTokens: 11 },
    { ...request, maxOutputTokens: undefined },
  ]) {
    expect(await guard.attempt(invalid, cannotSend)).toEqual({
      status: 'refused',
      reason: 'unbounded-request',
    });
  }
  expect(guard.snapshot()).toEqual({ ceilingNanoUsd: 12_000, reservedNanoUsd: 0, attempts: [] });
});

it('uses the per-request provider output limit and admits the exact ceiling', async () => {
  const guard = createCliReplaySpendGuard({ ...profile, ceilingNanoUsd: 5_500 });
  expect(
    await guard.attempt({ ...request, maxOutputTokens: 5 }, ({ maxOutputTokens }) => ({
      promptTokens: 100,
      outputTokens: maxOutputTokens,
      billedNanoUsd: 5_500,
    })),
  ).toMatchObject({ status: 'reported', maxOutputTokens: 5, reservedNanoUsd: 5_500 });
});

it.each([
  { promptTokens: 101, outputTokens: 2 },
  { promptTokens: 100, outputTokens: 11 },
  { promptTokens: 2, outputTokens: 2, cacheReadTokens: 2, cacheWriteTokens: 1 },
  { promptTokens: 2, outputTokens: 2, billedNanoUsd: 6_001 },
])('stops further forwarding if accounting falls outside the bound (%j)', async (report) => {
  const guard = createCliReplaySpendGuard(profile);
  expect(await guard.attempt(request, () => report)).toEqual({
    attempt: 1,
    status: 'bound-violated',
    maxPromptTokens: 100,
    maxOutputTokens: 10,
    reservedNanoUsd: 6_000,
  });
  expect(await guard.attempt(request, () => undefined)).toEqual({
    status: 'refused',
    reason: 'bound-violated',
  });
});
