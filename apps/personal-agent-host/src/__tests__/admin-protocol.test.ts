import { afterEach, describe, expect, it, vi } from 'vitest';

import { MaintenanceKey } from '../maintenance.js';
import { FakeRuntime } from '../runtime/fake.js';
import { cleanTempDirs, KEY } from './harness.js';
import { JSON_HEADERS, rawRequest, startHost, stopHosts } from './admin-harness.js';

afterEach(async () => {
  await stopHosts();
  await cleanTempDirs();
});

const PROVISION = {
  backend: 'container',
  provider: { type: 'anthropic', model: 'm' },
  keySource: 'account',
  apiKey: KEY,
};
const GOOD = { id: 'vera', ...PROVISION };

function putAccount(env: NodeJS.ProcessEnv, id: string, body: unknown) {
  return rawRequest(env, 'PUT', `/v1/accounts/${id}`, JSON.stringify(body), JSON_HEADERS);
}

interface IError {
  error: { code: string; message: string };
}

describe('the admin protocol', () => {
  it('returns the same terminal receipt by operation id after a host restart without another probe', async () => {
    const host = await startHost();
    const provider = {
      type: 'openai',
      model: 'original',
      baseUrl: 'https://relay.example.test/v1',
    };
    const input = { ...PROVISION, provider };
    expect((await putAccount(host.env, 'vera', input)).status).toBe(200);
    expect((await putAccount(host.env, 'second', input)).status).toBe(200);
    const operationId = 'b789314c-32e8-41a8-80c9-7f89856efe6d';
    const path = `/v1/accounts/vera/provider-operations/${operationId}`;
    const prepare = (model: string) =>
      rawRequest(
        host.env,
        'PUT',
        path,
        JSON.stringify({ model, expectedRevision: null }),
        JSON_HEADERS,
      );
    const probe = 'synthetic-operator-probe';
    const verify = vi.spyOn(host.runtime, 'verifyProvider');
    expect((await rawRequest(host.env, 'GET', path)).status).toBe(404);
    const prepared = await prepare('candidate');
    expect(prepared.status).toBe(200);
    expect(JSON.parse(prepared.body)).toMatchObject({
      result: { accountId: 'vera', operationId, status: 'prepared', expectedRevision: null },
    });
    expect(await prepare('candidate')).toEqual(prepared);
    expect((await prepare('different')).status).toBe(409);
    const crossAccount = path.replace('/vera/', '/second/');
    expect((await rawRequest(host.env, 'GET', crossAccount)).status).toBe(404);
    const executed = await rawRequest(
      host.env,
      'POST',
      `${path}/execute`,
      JSON.stringify({ probeApiKey: probe }),
      JSON_HEADERS,
    );
    expect(executed.status).toBe(200);
    expect(JSON.parse(executed.body)).toMatchObject({
      result: {
        operationId,
        status: 'committed',
        providerRevision: expect.any(String),
        changed: true,
      },
    });
    expect(executed.body).not.toContain(probe);
    expect(executed.body).not.toContain(KEY);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(host.runtime.wasStartedWithKey('vera', KEY)).toBe(true);

    await stopHosts();
    const restarted = await startHost({ dir: host.dir, runtime: host.runtime });
    expect(await rawRequest(restarted.env, 'GET', path)).toEqual(executed);
    expect(await rawRequest(restarted.env, 'POST', `${path}/execute`)).toEqual(executed);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(await restarted.audit()).not.toContain(probe);
  });

  it('validates operation path and JSON before execution and remembers a cancellation', async () => {
    const host = await startHost();
    expect((await putAccount(host.env, 'vera', PROVISION)).status).toBe(200);
    const collection = '/v1/accounts/vera/provider-operations';
    const path = `${collection}/72af66fb-ca01-4fd3-a82e-1ec131fbb20e`;
    const send = (method: string, route: string, body?: unknown) =>
      rawRequest(
        host.env,
        method,
        route,
        body === undefined ? undefined : JSON.stringify(body),
        JSON_HEADERS,
      );
    expect((await send('GET', `${collection}/invalid`)).status).toBe(400);
    expect((await send('GET', `${path}/execute`)).status).toBe(405);
    expect((await send('GET', `${path}/other`)).status).toBe(404);
    expect((await send('PUT', path, { model: 'next' })).status).toBe(400);
    const input = { model: 'next', expectedRevision: null };
    expect((await send('PUT', path, { ...input, probeApiKey: 'ignored' })).status).toBe(400);
    expect((await send('PUT', path, input)).status).toBe(200);
    expect((await send('POST', `${path}/execute`, { apiKey: 'unauthorized' })).status).toBe(400);
    expect((await send('POST', `${path}/cancel`, { extra: true })).status).toBe(400);
    const cancelled = await send('POST', `${path}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(JSON.parse(cancelled.body)).toMatchObject({ result: { status: 'cancelled' } });
    expect(await send('GET', path)).toEqual(cancelled);
  });

  it('drains a prepared change over its own route, and says busy and unsupported with typed codes', async () => {
    const host = await startHost();
    expect((await putAccount(host.env, 'vera', PROVISION)).status).toBe(200);
    const operation = '/v1/accounts/vera/provider-operations/72af66fb-ca01-4fd3-a82e-1ec131fbb20e';
    const send = (method: string, route: string, body?: unknown) =>
      rawRequest(
        host.env,
        method,
        route,
        body === undefined ? undefined : JSON.stringify(body),
        JSON_HEADERS,
      );
    const drain = `${operation}/drain`;
    expect((await send('POST', drain)).status).toBe(404);
    expect((await send('PUT', operation, { model: 'next', expectedRevision: null })).status).toBe(
      200,
    );
    expect((await send('GET', drain)).status).toBe(405);
    expect((await send('POST', drain, { wait: 5 })).status).toBe(400);
    expect((await send('POST', `${operation}/drains`)).status).toBe(404);

    const idle = await send('POST', drain);
    expect(idle.status).toBe(200);
    expect(JSON.parse(idle.body)).toEqual({ result: { state: 'idle' } });
    expect((await send('POST', drain, {})).body).toBe(idle.body);
    expect(host.runtime.maintenanceLease('vera')?.operationId).toBe(operation.split('/').pop());

    host.runtime.unitControl('vera').work = 1;
    expect(JSON.parse((await send('POST', drain)).body)).toEqual({ result: { state: 'busy' } });
    const busy = await send('POST', `${operation}/execute`);
    expect(busy.status).toBe(409);
    expect((JSON.parse(busy.body) as IError).error.code).toBe('unit-busy');
    expect(JSON.parse((await send('GET', operation)).body)).toMatchObject({
      result: { status: 'prepared' },
    });

    host.runtime.unitControl('vera').supported = false;
    const unsupported = await send('POST', drain);
    expect(unsupported.status).toBe(422);
    expect((JSON.parse(unsupported.body) as IError).error.code).toBe('unit-unsupported');
    expect(unsupported.body).not.toMatch(/signature|generation/iu);
  });

  it('says conflict and denied as typed errors of their own', async () => {
    const send = (env: NodeJS.ProcessEnv, method: string, route: string, body?: unknown) =>
      rawRequest(
        env,
        method,
        route,
        body === undefined ? undefined : JSON.stringify(body),
        JSON_HEADERS,
      );
    const operation = '/v1/accounts/vera/provider-operations/72af66fb-ca01-4fd3-a82e-1ec131fbb20e';
    const prepare = { model: 'next', expectedRevision: null };

    const held = await startHost();
    expect((await putAccount(held.env, 'vera', PROVISION)).status).toBe(200);
    expect((await send(held.env, 'PUT', operation, prepare)).status).toBe(200);
    const generation = (await held.runtime.inspect('vera')).generation ?? '';
    const rogue = JSON.stringify({
      version: 1,
      action: 'quiesce',
      accountId: 'vera',
      generation,
      operationId: '0c4d7d56-1b2b-4f58-8d88-6a0b3f7a7c11',
      nonce: 'n',
      expiresAt: 0,
      leaseMs: 120_000,
      signature: 's',
    });
    expect(await held.runtime.sendMaintenance('vera', generation, rogue)).toBe('ok');
    const conflict = await send(held.env, 'POST', `${operation}/drain`);
    expect(conflict.status).toBe(409);
    expect((JSON.parse(conflict.body) as IError).error.code).toBe('unit-conflict');
    await stopHosts();

    const foreign = await startHost({
      runtime: new FakeRuntime({ maintenanceKey: MaintenanceKey.generate().publicKey }),
    });
    expect((await putAccount(foreign.env, 'vera', PROVISION)).status).toBe(200);
    expect((await send(foreign.env, 'PUT', operation, prepare)).status).toBe(200);
    const denied = await send(foreign.env, 'POST', `${operation}/drain`);
    expect(denied.status).toBe(422);
    expect((JSON.parse(denied.body) as IError).error.code).toBe('unit-denied');
    expect(denied.body).not.toMatch(/signature"|generation"/iu);
  });

  it('records a bound cancellation before prepare and replays it after a restart', async () => {
    const host = await startHost();
    const account = await putAccount(host.env, 'vera', PROVISION);
    expect(account.status).toBe(200);
    const { createdAt } = JSON.parse(account.body).result;
    const operationId = 'b789314c-32e8-41a8-80c9-7f89856efe6d';
    const operation = `/v1/accounts/vera/provider-operations/${operationId}`;
    const cancel = `${operation}/cancel`;
    const binding = { model: 'candidate', expectedRevision: null, accountCreatedAt: createdAt };
    const send = (env: NodeJS.ProcessEnv, method: string, route: string, body?: unknown) =>
      rawRequest(
        env,
        method,
        route,
        body === undefined ? undefined : JSON.stringify(body),
        JSON_HEADERS,
      );

    expect((await send(host.env, 'POST', cancel, {})).status).toBe(404);
    expect(
      (await send(host.env, 'POST', cancel, { model: 'candidate', expectedRevision: null })).status,
    ).toBe(400);
    expect(
      (
        await send(host.env, 'POST', cancel, {
          ...binding,
          accountCreatedAt: '2000-01-01T00:00:00.000Z',
        })
      ).status,
    ).toBe(409);
    expect(
      (await send(host.env, 'POST', cancel, { ...binding, expectedRevision: operationId })).status,
    ).toBe(409);
    expect((await send(host.env, 'GET', operation)).status).toBe(404);

    const cancelled = await send(host.env, 'POST', cancel, binding);
    expect(cancelled.status).toBe(200);
    expect(JSON.parse(cancelled.body)).toMatchObject({
      result: {
        operationId,
        status: 'cancelled',
        accountCreatedAt: createdAt,
        providerRevision: null,
        changed: false,
      },
    });
    await stopHosts();

    const reopened = await startHost({ dir: host.dir, runtime: host.runtime });
    const verify = vi.spyOn(reopened.runtime, 'verifyProvider');
    expect(await send(reopened.env, 'GET', operation)).toEqual(cancelled);
    expect(await send(reopened.env, 'POST', cancel, binding)).toEqual(cancelled);
    expect(await send(reopened.env, 'PUT', operation, binding)).toEqual(cancelled);
    expect(await send(reopened.env, 'POST', `${operation}/execute`)).toEqual(cancelled);
    expect(
      (await send(reopened.env, 'PUT', operation, { ...binding, model: 'other' })).status,
    ).toBe(409);
    expect(verify).not.toHaveBeenCalled();
  });

  it('changes an existing provider atomically through its revision endpoint', async () => {
    const host = await startHost();
    const account = '/v1/accounts/vera';
    const path = `${account}/provider`;
    const put = (body: unknown) =>
      rawRequest(host.env, 'PUT', path, JSON.stringify(body), JSON_HEADERS);
    expect((await putAccount(host.env, 'vera', PROVISION)).status).toBe(200);
    const provider = { ...PROVISION.provider, model: 'next' };
    expect((await put({ provider })).status).toBe(400);
    expect(
      (await put({ provider: { ...provider, extra: true }, expectedRevision: null })).status,
    ).toBe(400);
    expect((await rawRequest(host.env, 'POST', path)).status).toBe(405);
    expect((await putAccount(host.env, 'vera', { ...PROVISION, provider })).status).toBe(409);

    const changed = await put({ provider, expectedRevision: null });
    expect(changed.status).toBe(200);
    const result = JSON.parse(changed.body).result;
    expect(result).toMatchObject({ provider, providerRevision: expect.any(String) });
    expect((await put({ provider, expectedRevision: null })).body).toBe(changed.body);
    expect(
      (await put({ provider: { ...provider, model: 'stale' }, expectedRevision: null })).status,
    ).toBe(409);
    expect(changed.body).not.toContain(KEY);
  });

  it('accepts a probe credential only on the provider JSON endpoint and never returns it', async () => {
    const host = await startHost();
    const previous = { type: 'openai', model: 'first', baseUrl: 'https://relay.example.test/v1' };
    const account = 'vera';
    const path = `/v1/accounts/${account}/provider`;
    const provisioning = { ...PROVISION, provider: previous };
    const spent = 'p-fixture-failed-probe';
    const fresh = 'p-fixture-fresh-probe';
    const put = (probeApiKey: unknown) =>
      rawRequest(
        host.env,
        'PUT',
        path,
        JSON.stringify({
          provider: { ...previous, model: 'next' },
          expectedRevision: null,
          probeApiKey,
        }),
        JSON_HEADERS,
      );

    expect(
      (await putAccount(host.env, account, { ...provisioning, probeApiKey: spent })).status,
    ).toBe(400);
    expect((await putAccount(host.env, account, provisioning)).status).toBe(200);
    const verify = vi
      .spyOn(host.runtime, 'verifyProvider')
      .mockRejectedValueOnce(new Error(`rejected ${spent}`));
    expect((await put(8)).status).toBe(400);
    expect((await put(`${KEY} `)).status).toBe(400);
    expect(verify).not.toHaveBeenCalled();
    const rejected = await put(spent);
    expect(rejected.status).toBe(502);
    expect(rejected.body).toContain('rejected [redacted]');
    expect(rejected.body).not.toContain(spent);

    const changed = await put(fresh);
    expect(changed.status).toBe(200);
    expect(changed.body).not.toContain(fresh);
    expect((await put(fresh)).body).toBe(changed.body);
    expect(verify.mock.calls.map(([, secrets]) => secrets.modelApiKey)).toEqual([spent, fresh]);
    expect(host.runtime.wasStartedWithKey(account, KEY)).toBe(true);
    expect(await host.audit()).not.toContain(spent);
    expect(await host.audit()).not.toContain(fresh);
  });

  it('answers a typed error with a status for every malformed request', async () => {
    const host = await startHost();
    const post = (path: string, body: unknown, headers = JSON_HEADERS) =>
      rawRequest(
        host.env,
        'POST',
        path,
        typeof body === 'string' ? body : JSON.stringify(body),
        headers,
      );

    const cases: Array<[string, Awaited<ReturnType<typeof post>>, number]> = [
      ['unknown field', await post('/v1/accounts', { ...GOOD, extra: 1 }), 400],
      [
        'unknown provider field',
        await post('/v1/accounts', { ...GOOD, provider: { type: 'a', x: 1 } }),
        400,
      ],
      ['unknown limit field', await post('/v1/accounts', { ...GOOD, limits: { disk: 1 } }), 400],
      ['missing field', await post('/v1/accounts', { id: 'vera' }), 400],
      ['wrong type', await post('/v1/accounts', { ...GOOD, id: 7 }), 400],
      ['array body', await post('/v1/accounts', '[]'), 400],
      ['not JSON', await post('/v1/accounts', 'nope'), 400],
      ['no body', await post('/v1/accounts', ''), 400],
      [
        'wrong content type',
        await post('/v1/accounts', JSON.stringify(GOOD), { 'content-type': 'text/plain' }),
        415,
      ],
      [
        'oversize',
        await post(
          '/v1/accounts',
          JSON.stringify({ ...GOOD, apiKey: 'k'.repeat(70_000) }),
          JSON_HEADERS,
        ),
        413,
      ],
      [
        'parameters on a plain action',
        await post('/v1/accounts/vera/suspend', { force: true }),
        400,
      ],
      ['delete without confirmation', await post('/v1/accounts/vera/delete', {}), 400],
      ['unknown route', await rawRequest(host.env, 'GET', '/v1/nothing'), 404],
      ['unknown action', await post('/v1/accounts/vera/explode', {}), 404],
      ['wrong method', await rawRequest(host.env, 'DELETE', '/v1/accounts/vera'), 405],
      ['wrong method on status', await post('/v1/status', {}), 405],
      ['query string', await rawRequest(host.env, 'GET', '/v1/accounts?all=1'), 400],
      [
        'body on a GET',
        await rawRequest(host.env, 'GET', '/v1/accounts', '{}', {
          ...JSON_HEADERS,
          'content-length': '2',
        }),
        400,
      ],
      ['malformed id in the path', await rawRequest(host.env, 'GET', '/v1/accounts/Bad_Id'), 400],
    ];
    for (const [name, response, status] of cases) {
      expect(response.status, name).toBe(status);
      expect(response.body, name).not.toBe('');
      const body = JSON.parse(response.body) as IError;
      expect(typeof body.error.message, name).toBe('string');
      expect(response.body, name).not.toContain(KEY);
    }
    expect(host.runtime.unitCount()).toBe(0);
    expect(await host.audit()).toContain('"command":"request","account":null,"result":"refused"');
    expect(await host.audit()).not.toContain(KEY);
  });

  it('takes the backend as an optional field and still refuses unknown ones', async () => {
    const host = await startHost();
    const { backend: _omitted, ...withoutBackend } = GOOD;
    const created = await rawRequest(
      host.env,
      'POST',
      '/v1/accounts',
      JSON.stringify(withoutBackend),
      JSON_HEADERS,
    );
    expect(created.status).toBe(200);
    expect(created.body).toContain('"backend":"container"');
    const unknown = await rawRequest(
      host.env,
      'POST',
      '/v1/accounts',
      JSON.stringify({ ...withoutBackend, id: 'other', engine: 'vm' }),
      JSON_HEADERS,
    );
    expect(unknown.status).toBe(400);
    const wrongType = await rawRequest(
      host.env,
      'POST',
      '/v1/accounts',
      JSON.stringify({ ...withoutBackend, id: 'other', backend: 7 }),
      JSON_HEADERS,
    );
    expect(wrongType.status).toBe(400);
  });

  it('provisions once across concurrent PUTs and keeps the original key and suspended state', async () => {
    const host = await startHost();
    const input = { ...PROVISION, limits: { pids: 192 } };
    const [first, repeat] = await Promise.all([
      putAccount(host.env, 'vera', input),
      putAccount(host.env, 'vera', input),
    ]);
    expect(first.status).toBe(200);
    expect(repeat).toEqual(first);
    expect(JSON.parse(first.body)).toMatchObject({ result: { id: 'vera', state: 'active' } });
    expect(first.body).not.toContain(KEY);
    expect(host.runtime.unitCount()).toBe(1);
    expect(host.runtime.calls.filter((call) => call === 'start:vera')).toHaveLength(1);

    const differentKey = 'a-different-key-that-must-not-be-stored';
    expect(await putAccount(host.env, 'vera', { ...input, apiKey: differentKey })).toEqual(first);
    const suspended = await rawRequest(host.env, 'POST', '/v1/accounts/vera/suspend');
    expect(suspended.status).toBe(200);
    expect(JSON.parse(suspended.body)).toMatchObject({ result: { state: 'suspended' } });

    await stopHosts();
    const restarted = await startHost({
      dir: host.dir,
      runtime: host.runtime,
      extra: { PERSONAL_AGENT_HOST_MEMORY_MB: '4096', PERSONAL_AGENT_HOST_PIDS: '768' },
    });
    const { provider, keySource } = input;
    expect(await putAccount(restarted.env, 'vera', { provider, keySource })).toEqual(suspended);
    expect(host.runtime.calls.filter((call) => call === 'start:vera')).toHaveLength(1);
    expect((await rawRequest(restarted.env, 'POST', '/v1/accounts/vera/resume')).status).toBe(200);
    expect(host.runtime.wasStartedWithKey('vera', KEY)).toBe(true);
    const audit = await restarted.audit();
    expect(audit).toContain('"command":"ensure-account","account":"vera","result":"ok"');
    expect(audit).not.toContain(KEY);
    expect(audit).not.toContain(differentKey);
  });

  it('rejects a body id, a missing creation key, and attempts to change an existing account', async () => {
    const host = await startHost();
    const { provider, keySource } = PROVISION;
    const settings = { provider, keySource };
    expect((await putAccount(host.env, 'vera', GOOD)).status).toBe(400);
    const noKey = await putAccount(host.env, 'vera', settings);
    expect(noKey.status).toBe(400);
    expect(JSON.parse(noKey.body)).toMatchObject({ error: { code: 'invalid-input' } });
    const created = await putAccount(host.env, 'vera', PROVISION);
    expect(created.status).toBe(200);

    for (const changes of [
      { provider: { ...provider, type: 'openai' } },
      { provider: { type: provider.type } },
      { provider: { ...provider, baseUrl: 'https://provider.example.test' } },
      { keySource: 'operator' },
      { backend: 'vm' },
      { limits: { memoryMb: 256 } },
      { limits: { cpus: 0.5 } },
      { limits: { pids: 64 } },
    ]) {
      const conflict = await putAccount(host.env, 'vera', { ...settings, ...changes });
      expect(conflict.status).toBe(409);
      expect(JSON.parse(conflict.body)).toMatchObject({ error: { code: 'conflict' } });
    }
    expect((await putAccount(host.env, 'vera', { ...settings, apiKey: '' })).status).toBe(400);
    expect(await rawRequest(host.env, 'GET', '/v1/accounts/vera')).toEqual(created);
  });

  it('refuses PUT while failed creation or deletion is awaiting recovery', async () => {
    const host = await startHost();
    host.runtime.failNext('provision');
    host.runtime.failNext('destroy');
    expect((await putAccount(host.env, 'unfinished', PROVISION)).status).toBe(502);

    expect((await putAccount(host.env, 'removing', PROVISION)).status).toBe(200);
    host.runtime.failNext('destroy');
    const deletion = await rawRequest(
      host.env,
      'POST',
      '/v1/accounts/removing/delete',
      JSON.stringify({ confirmation: 'removing' }),
      JSON_HEADERS,
    );
    expect(deletion.status).toBe(502);

    for (const id of ['unfinished', 'removing']) {
      const busy = await putAccount(host.env, id, PROVISION);
      expect(busy.status).toBe(409);
      expect(JSON.parse(busy.body)).toMatchObject({ error: { code: 'busy' } });
    }
  });

  it('accepts an empty body or an empty object for actions without parameters', async () => {
    const host = await startHost();
    await host.cli(['add', 'vera', '--provider', 'anthropic'], KEY);
    expect((await rawRequest(host.env, 'POST', '/v1/accounts/vera/suspend')).status).toBe(200);
    expect(
      (await rawRequest(host.env, 'POST', '/v1/accounts/vera/resume', '{}', JSON_HEADERS)).status,
    ).toBe(200);
  });

  it('carries the control plane error code through', async () => {
    const host = await startHost();
    const missing = await rawRequest(host.env, 'GET', '/v1/accounts/nobody');
    expect(missing.status).toBe(404);
    expect((JSON.parse(missing.body) as IError).error.code).toBe('not-found');
    const created = await rawRequest(
      host.env,
      'POST',
      '/v1/accounts',
      JSON.stringify(GOOD),
      JSON_HEADERS,
    );
    expect(created.status).toBe(200);
    const again = await rawRequest(
      host.env,
      'POST',
      '/v1/accounts',
      JSON.stringify(GOOD),
      JSON_HEADERS,
    );
    expect(again.status).toBe(409);
    expect((JSON.parse(again.body) as IError).error.code).toBe('conflict');
  });
});
