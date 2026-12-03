import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSON_HEADERS, rawRequest, startHost, stopHosts } from './admin-harness.js';
import { cleanTempDirs, KEY } from './harness.js';

afterEach(async () => {
  await stopHosts();
  await cleanTempDirs();
});

describe('maintenance admin socket', () => {
  it('recovers a cancellation after its socket response is lost and refuses unverified execution', async () => {
    const host = await startHost();
    const account = await rawRequest(
      host.env,
      'PUT',
      '/v1/accounts/alice',
      JSON.stringify({
        backend: 'container',
        provider: { type: 'openai', model: 'old' },
        keySource: 'account',
        apiKey: KEY,
      }),
      JSON_HEADERS,
    );
    expect(account.status).toBe(200);
    const createdAt: string = JSON.parse(account.body).result.createdAt;
    const operationId = randomUUID();
    const provider = `/v1/accounts/alice/provider-operations/${operationId}`;
    expect(
      (
        await rawRequest(
          host.env,
          'PUT',
          provider,
          JSON.stringify({ model: 'new', expectedRevision: null }),
          JSON_HEADERS,
        )
      ).status,
    ).toBe(200);
    const path = `/v1/accounts/alice/maintenance-operations/${operationId}`;
    const binding = {
      accountCreatedAt: createdAt,
      expectedRevision: null,
      containerId: 'a'.repeat(64),
      processGeneration: randomUUID(),
    };
    const inspect = host.runtime.inspect.bind(host.runtime);
    vi.spyOn(host.runtime, 'inspect').mockImplementation(async (id) => ({
      ...(await inspect(id)),
      containerId: binding.containerId,
    }));
    expect(
      (await rawRequest(host.env, 'PUT', path, JSON.stringify(binding), JSON_HEADERS)).status,
    ).toBe(200);
    const body = JSON.stringify(binding);
    await new Promise<void>((resolve, reject) => {
      const req = request(
        { socketPath: host.socket, method: 'POST', path: `${path}/cancel`, headers: JSON_HEADERS },
        (res) => {
          res.destroy();
          resolve();
        },
      );
      req.on('error', reject);
      req.end(body);
    });
    const receipt = await rawRequest(host.env, 'GET', path);
    expect(receipt.status).toBe(200);
    expect(JSON.parse(receipt.body).result.status).toBe('cancelled');
    expect(await rawRequest(host.env, 'POST', `${path}/cancel`, body, JSON_HEADERS)).toEqual(
      receipt,
    );
    expect(await rawRequest(host.env, 'PUT', path, body, JSON_HEADERS)).toEqual(receipt);
    expect((await rawRequest(host.env, 'POST', `${path}/execute`)).status).toBe(404);
    expect((await rawRequest(host.env, 'POST', `${provider}/execute`)).status).not.toBe(200);
    await stopHosts();
    const restarted = await startHost({ dir: host.dir, runtime: host.runtime });
    expect(await rawRequest(restarted.env, 'GET', path)).toEqual(receipt);
  });
});
