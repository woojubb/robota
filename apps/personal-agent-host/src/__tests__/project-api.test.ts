import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ControlPlane } from '../control-plane.js';
import { cleanTempDirs, tempDir } from './harness.js';
import { startHost, stopHosts } from './admin-harness.js';

afterEach(async () => {
  vi.useRealTimers();
  await stopHosts();
  await cleanTempDirs();
});

async function launch() {
  const dir = await tempDir();
  const a = randomBytes(32).toString('base64url');
  const b = randomBytes(32).toString('base64url');
  const releases = ['docs@1', 'docs@2', 'restricted@1'];
  const catalog = join(dir, 'releases.json');
  await writeFile(
    catalog,
    JSON.stringify({
      version: 1,
      releases: releases.map((id) => ({
        id,
        contract: 'basic-v1',
        stateSchema: 'basic-v1',
        imageId: 'sha256:' + 'a'.repeat(64),
      })),
    }),
  );
  const policy = join(dir, 'projects.json');
  const apiKeyFile = join(dir, 'synthetic.key');
  await writeFile(apiKeyFile, randomBytes(20).toString('hex'), { mode: 0o600 });
  const projects = [a, b].map((key, i) => ({
    id: 'service-' + i,
    tokenHash: createHash('sha256').update(key).digest('hex'),
    releases: releases.slice(0, 2),
    templates: ['docs@1'],
    keySource: 'account',
    apiKeyFile,
    provider: {
      type: 'openai',
      model: 'synthetic-' + i,
      baseUrl: 'https://provider.internal.invalid/v1',
    },
    maxInstances: 1,
  }));
  await writeFile(policy, JSON.stringify({ version: 1, projects }), { mode: 0o600 });
  const extra = { ROBOTA_AGENT_RELEASE_CATALOG: catalog, ROBOTA_AGENT_PROJECTS_FILE: policy };
  const host = await startHost({ dir, extra });
  const base = '/v1/spaces/workspace/agents/support';
  const socketPath = join(dir, 'projects', 'projects.sock');
  const call = (key: string, method: string, path: string, body?: unknown) =>
    new Promise<{ status: number; data: Record<string, string> }>((resolve, reject) => {
      const req = request(
        {
          socketPath,
          method,
          path,
          headers: { Authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode!,
              data: JSON.parse(Buffer.concat(chunks).toString()),
            }),
          );
        },
      );
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  return { dir, a, b, base, host, policy, projects, extra, socketPath, call };
}

it('scopes the API, quotas and release revisions to the authenticated project across restart', async () => {
  const { dir, a, b, base, host, extra, socketPath, call } = await launch();
  expect((await stat(socketPath)).mode & 0o777).toBe(0o600);
  expect((await call('', 'GET', base)).status).toBe(401);
  expect((await call(a, 'GET', '/v1/accounts')).status).toBe(404);
  expect((await call(a, 'PUT', base, { release: 'restricted@1' })).status).toBe(403);
  expect(
    (await call(a, 'PUT', base, { release: 'docs@1', provider: { type: 'different' } })).status,
  ).toBe(400);
  const [first, again] = await Promise.all([
    call(a, 'PUT', base, { release: 'docs@1' }),
    call(a, 'PUT', base, { release: 'docs@1' }),
  ]);
  expect(first.status).toBe(200);
  expect(again).toEqual(first);
  expect((await call(b, 'GET', base)).status).toBe(404);
  expect(await call(b, 'GET', base + '/attestation')).toEqual({
    status: 404,
    data: { error: 'not-found' },
  });
  expect((await call(a, 'PUT', base + '2', { release: 'docs@1' })).status).not.toBe(200);
  const other = await call(b, 'PUT', base, { release: 'docs@1' });
  expect(other.status).toBe(200);
  expect(other.data.url).not.toBe(first.data.url);
  const change = { release: 'docs@2', expectedRevision: first.data.revision };
  const next = await call(a, 'PUT', base + '/release', change);
  expect(next.data.release).toBe('docs@2');
  const observed = await call(a, 'GET', base + '/attestation');
  expect(observed.status).toBe(200);
  expect(observed.data).toMatchObject({
    releaseId: 'docs@2',
    releaseRevision: next.data.revision,
    providerType: 'openai',
    modelId: 'synthetic-0',
  });
  const otherObserved = await call(b, 'GET', base + '/attestation');
  expect(otherObserved.status).toBe(200);
  expect(otherObserved.data).toMatchObject({
    releaseId: 'docs@1',
    releaseRevision: other.data.revision,
    providerType: 'openai',
    modelId: 'synthetic-1',
  });
  const response = JSON.stringify(observed.data);
  expect(response).not.toContain('provider.internal.invalid');
  expect(response).not.toContain(await readFile(join(dir, 'synthetic.key'), 'utf8'));
  expect(response).not.toContain(a);

  expect(await call(a, 'PUT', base + '/release', change)).toEqual(next);
  expect((await call(a, 'PUT', base, { release: 'docs@1' })).status).toBe(409);
  const back = await call(a, 'POST', base + '/rollback', { expectedRevision: next.data.revision });
  expect(back.data.release).toBe('docs@1');
  expect(
    await call(a, 'POST', base + '/rollback', { expectedRevision: next.data.revision }),
  ).toEqual(back);
  await stopHosts();
  await startHost({ dir, extra, runtime: host.runtime });
  expect(await call(a, 'GET', base)).toEqual(back);
  expect(await call(b, 'GET', base)).toEqual(other);
});

it('issues short-lived scoped tickets and reloads a replaced project policy', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2030, 0, 1, 0, 0, 0, 900) });
  const { a, b, base, host, policy, projects, call } = await launch();
  await call(a, 'PUT', base, { release: 'docs@1' });
  const session = randomUUID();
  const route = base + '/sessions/' + session + '/ticket';
  const ticket = await call(a, 'POST', route);
  expect(ticket.status).toBe(200);
  expect(ticket.data.token.split('.').slice(0, 2)).toEqual(['s1', session]);
  expect(ticket.data.expiresAt).toBe('2030-01-01T00:05:00.000Z');
  expect(new URL(ticket.data.url).pathname).toBe('/v1/sessions/' + session);
  expect((await call(b, 'POST', route)).status).toBe(404);
  const grant = await call(a, 'POST', base + '/connectors/docs/ticket', { method: 'GET' });
  expect(grant.data.token.split('.').slice(0, 2)).toEqual(['gr1', 'docs']);
  const hash = '1'.repeat(64);
  const write = await call(a, 'POST', base + '/connectors/docs/ticket', {
    method: 'PUT',
    expectedRevision: 'initial',
    bodySha256: hash,
  });
  expect(write.data.token.split('.').slice(0, 2)).toEqual(['gw1', 'docs~initial~' + hash]);
  const del = await call(a, 'POST', base + '/connectors/docs/ticket', {
    method: 'DELETE',
    expectedRevision: 'initial',
  });
  expect(del.data.token.split('.').slice(0, 2)).toEqual(['gd1', 'docs~initial']);
  expect(
    (
      await call(a, 'POST', base + '/connectors/docs/ticket', {
        method: 'PUT',
        expectedRevision: 'initial',
        bodySha256: 'invalid',
      })
    ).status,
  ).toBe(400);
  expect((await call(a, 'POST', base + '/sessions/invalid/ticket')).status).toBe(404);
  await writeFile(policy, JSON.stringify({ version: 1, projects: [projects[1]] }));
  expect((await call(a, 'POST', route)).status).toBe(401);
  const audit = await readFile(join(host.dir, 'audit.log'), 'utf8');
  expect(audit).not.toContain(a);
  expect(audit).not.toContain(ticket.data.token);
});

it('lets a project publish immutable recipe versions and reuse them across restart within its policy', async () => {
  const { a, b, base, call, dir, extra, host } = await launch();
  const recipe = {
    template: 'docs@1',
    recipe: {
      instructions: 'Use project documentation.',
      knowledge: [{ title: 'Hours', text: 'Weekdays' }],
    },
  };
  const publish = (key: string, body: unknown) => call(key, 'PUT', '/v1/recipes/help@1', body);
  const [published, retried] = await Promise.all([publish(a, recipe), publish(a, recipe)]);
  expect(published.status).toBe(200);
  expect(retried).toEqual(published);
  expect((await publish(a, { ...recipe, recipe: { instructions: 'Replacement' } })).status).toBe(
    409,
  );
  expect((await publish(a, { ...recipe, template: 'restricted@1' })).status).toBe(403);
  expect((await publish(a, { ...recipe, recipe: { imageId: 'replaced' } })).status).toBe(400);
  expect(
    (
      await publish(a, {
        ...recipe,
        recipe: {
          connectors: [{ id: 'other', url: 'https://outside.example/mcp', tools: ['search'] }],
        },
      })
    ).status,
  ).toBe(403);
  expect((await call(a, 'GET', '/v1/recipes/help@1')).data).toEqual({
    ...published.data,
    recipe: recipe.recipe,
  });
  expect((await call(b, 'GET', '/v1/recipes/help@1')).status).toBe(404);
  const ownB = await publish(b, recipe);
  expect(ownB.data.release).not.toBe(published.data.release);
  const input = { release: published.data.release };
  expect((await call(b, 'PUT', base, input)).status).toBe(403);
  const agent = await call(a, 'PUT', base, input);
  expect(agent.data.release).toBe(published.data.release);
  await stopHosts();
  await startHost({ dir, extra, runtime: host.runtime });
  expect(await publish(a, recipe)).toEqual(published);
  expect(await call(a, 'PUT', base, input)).toEqual(agent);
});

it('keeps a template immutable before first use and permits publishing-only projects', async () => {
  const { a, base, call, policy, projects, dir, extra, host } = await launch();
  await writeFile(
    policy,
    JSON.stringify({ version: 1, projects: [{ ...projects[0], releases: [] }] }),
  );
  expect((await call(a, 'PUT', base, { release: 'docs@1' })).status).toBe(403);
  const create = await call(a, 'PUT', '/v1/recipes/project@1', { template: 'docs@1', recipe: {} });
  expect((await call(a, 'PUT', base, { release: create.data.release })).status).toBe(200);
  await stopHosts();
  const catalog = JSON.parse(await readFile(extra.ROBOTA_AGENT_RELEASE_CATALOG, 'utf8'));
  catalog.releases[0].imageId = 'sha256:' + 'f'.repeat(64);
  await writeFile(extra.ROBOTA_AGENT_RELEASE_CATALOG, JSON.stringify(catalog));
  await expect(startHost({ dir, extra, runtime: host.runtime })).rejects.toThrow('immutable');
});

it('loads only the provider credential bound to the requested instance and preserves it on retry', async () => {
  const { a, base, call, policy, projects, dir, host } = await launch();
  const bindings = join(dir, 'keys');
  await mkdir(bindings, { mode: 0o700 });
  const { apiKeyFile: unused, ...project } = projects[0];
  expect(unused).toBeTruthy();
  await writeFile(
    policy,
    JSON.stringify({
      version: 1,
      projects: [{ ...project, apiKeyDirectory: bindings, maxInstances: 2 }],
    }),
  );
  for (const name of ['support', 'other']) {
    const digest = createHash('sha256')
      .update(JSON.stringify([project.id, 'workspace', name]))
      .digest('hex');
    const file = join(bindings, digest + '.key'),
      key = randomBytes(32).toString('hex');
    const path = base.replace('/support', '/' + name);
    expect((await call(a, 'PUT', path, { release: 'docs@1' })).status).toBe(400);
    await writeFile(file, key, { mode: 0o600 });
    const exact = await call(a, 'PUT', path, { release: 'docs@1', requireStagedKey: true });
    expect(exact.status).toBe(200);
    const snapshot = await call(a, 'GET', path + '/attestation');
    expect(snapshot.status).toBe(200);
    expect(exact.data.confirmedCredential).toEqual({
      instanceGeneration: snapshot.data.instanceGeneration,
      credentialGeneration: snapshot.data.credentialGeneration,
    });
    expect(snapshot.data.runtimeGeneration).toMatch(/^[a-f0-9]{64}$/);
    const created = await call(a, 'PUT', path, { release: 'docs@1' });
    expect(created.status).toBe(200);
    expect(host.runtime.wasStartedWithKey('p-' + digest.slice(0, 28), key)).toBe(true);
    await writeFile(file, randomBytes(32).toString('hex'));
    expect((await call(a, 'PUT', path, { release: 'docs@1', requireStagedKey: true })).status).toBe(
      409,
    );
    expect((await call(a, 'GET', path + '/attestation')).data.credentialGeneration).toBe(
      snapshot.data.credentialGeneration,
    );
    await unlink(file);
    expect((await call(a, 'PUT', path, { release: 'docs@1', requireStagedKey: true })).status).toBe(
      409,
    );
    expect(await call(a, 'PUT', path, { release: 'docs@1' })).toEqual(created);
  }
});

async function strictProject() {
  const host = await launch();
  const project = host.projects[0];
  const strict = {
    ...project,
    apiKeyFile: undefined,
    apiKeyDirectory: host.dir,
    creationMode: 'operations',
  };
  const setPolicy = () =>
    writeFile(host.policy, JSON.stringify({ version: 2, projects: [strict, host.projects[1]] }));
  await setPolicy();
  const binding = createHash('sha256')
    .update(JSON.stringify([project.id, 'workspace', 'support']))
    .digest('hex');
  const make = (slotGeneration = 1) => {
    const operationId = randomUUID();
    const key = randomBytes(32).toString('base64url');
    const ownerGeneration = randomUUID();
    const credentialVersion = randomUUID();
    const release = 'docs@1';
    const fields = [
      project.id,
      'workspace',
      'support',
      operationId,
      slotGeneration,
      ownerGeneration,
      credentialVersion,
      release,
    ];
    const keyProof = createHmac('sha256', key)
      .update(JSON.stringify(['robota-create-key-v1', ...fields]))
      .digest('hex');
    return {
      operationId,
      key,
      file: join(host.dir, `${binding}.${operationId}.${credentialVersion}.key`),
      path: host.base + '/creation-operations/' + operationId,
      body: { slotGeneration, ownerGeneration, credentialVersion, release, keyProof },
      intentDigest: createHash('sha256')
        .update(JSON.stringify(['robota-create-intent-v1', ...fields, keyProof]))
        .digest('hex'),
    };
  };
  return { ...host, make, strict, setPolicy };
}

it('persists cancellation before prepare, preserves receipt after restart and fences legacy creation', async () => {
  const { make, call, a, b, base, host, dir, extra, policy, projects } = await strictProject();
  const first = make();
  expect((await call(a, 'GET', first.path)).status).toBe(404);
  const cancelled = await call(a, 'PUT', first.path + '/cancellation', first.body);
  expect(cancelled.status).toBe(200);
  expect(cancelled.data).toMatchObject({
    status: 'cancelled',
    intentDigest: first.intentDigest,
    operationId: first.operationId,
  });
  expect(cancelled.data).not.toHaveProperty('keyProof');
  expect(await call(a, 'PUT', first.path, first.body)).toEqual(cancelled);
  expect(await call(a, 'POST', first.path + '/execute', first.body)).toEqual(cancelled);
  expect(
    (
      await call(a, 'PUT', first.path + '/cancellation', {
        ...first.body,
        ownerGeneration: randomUUID(),
      })
    ).status,
  ).toBe(409);
  expect((await call(b, 'GET', first.path)).status).not.toBe(200);
  expect((await call(a, 'GET', base)).status).toBe(404);
  await host.host.stop();
  await writeFile(policy, JSON.stringify({ version: 1, projects }));
  await startHost({ dir, extra, runtime: host.runtime });
  expect(await call(a, 'GET', first.path)).toEqual(cancelled);
  expect(
    (await call(a, 'PUT', base, { release: 'docs@1', requireStagedKey: true })).status,
  ).not.toBe(200);
  expect((await call(b, 'PUT', base, { release: 'docs@1' })).status).toBe(200);
});

it('rejects substituted staging and returns one committed receipt across retries and late cancellation', async () => {
  const { make, call, a, b, base, host } = await strictProject();
  const op = make();
  expect((await call(a, 'PUT', op.path, op.body)).data.status).toBe('prepared');
  expect((await call(a, 'POST', op.path + '/execute', op.body)).status).toBe(409);
  await writeFile(op.file, randomBytes(32).toString('hex'), { mode: 0o600 });
  expect((await call(a, 'POST', op.path + '/execute', op.body)).status).toBe(409);
  expect((await call(a, 'GET', op.path)).data.status).toBe('prepared');
  await writeFile(op.file, op.key);
  const [one, two] = await Promise.all([
    call(a, 'POST', op.path + '/execute', op.body),
    call(a, 'POST', op.path + '/execute', op.body),
  ]);
  expect(one.status).toBe(200);
  expect(one.data).toMatchObject({ status: 'committed', intentDigest: op.intentDigest });
  expect(two).toEqual(one);
  await unlink(op.file);
  expect(await call(a, 'PUT', op.path + '/cancellation', op.body)).toEqual(one);
  expect(await call(a, 'POST', op.path + '/execute', op.body)).toEqual(one);
  expect((await call(a, 'GET', base + '/attestation')).data).toMatchObject({
    instanceGeneration: one.data.instanceGeneration,
    credentialGeneration: one.data.credentialGeneration,
  });
  expect((await call(b, 'GET', base)).status).toBe(404);
  expect(JSON.stringify(one.data)).not.toContain(op.key);
  expect(await host.audit()).not.toContain(op.key);
});

it('retires a vacant generation and rejects old creates and repeated advancement', async () => {
  const { make, call, a, base } = await strictProject();
  const cancelled = make();
  const late = make();
  const slot = base + '/creation-slot';
  expect((await call(a, 'GET', slot)).data.slotGeneration).toBe(1);
  expect((await call(a, 'PUT', cancelled.path + '/cancellation', cancelled.body)).data.status).toBe(
    'cancelled',
  );
  expect(
    (await call(a, 'POST', slot + '/advance', { expectedGeneration: 1 })).data.slotGeneration,
  ).toBe(2);
  expect((await call(a, 'POST', slot + '/advance', { expectedGeneration: 1 })).status).toBe(409);
  expect((await call(a, 'PUT', late.path, late.body)).status).toBe(409);
  const next = make(2);
  expect((await call(a, 'PUT', next.path, next.body)).data.status).toBe('prepared');
  expect((await call(a, 'PUT', cancelled.path, cancelled.body)).data.status).toBe('cancelled');
});

it('keeps an unconfirmed runtime dispatch pending on every socket replay after restart', async () => {
  const { make, call, a, base, host, dir, extra } = await strictProject();
  const op = make();
  expect((await call(a, 'PUT', op.path, op.body)).data.status).toBe('prepared');
  await writeFile(op.file, op.key, { mode: 0o600 });
  host.runtime.failNext('start');
  const observed = await call(a, 'POST', op.path + '/execute', op.body);
  expect(observed.status).toBe(202);
  expect(observed.data).toMatchObject({
    intentDigest: op.intentDigest,
    status: 'recovery_required',
  });
  expect(observed.data).not.toHaveProperty('instanceGeneration');
  expect(await call(a, 'PUT', op.path + '/cancellation', op.body)).toEqual(observed);
  await host.host.stop();
  await startHost({ dir, extra, runtime: host.runtime });
  expect(await call(a, 'GET', op.path)).toEqual(observed);
  expect(await call(a, 'POST', op.path + '/execute', op.body)).toEqual(observed);
  expect(
    (await call(a, 'POST', base + '/creation-slot/advance', { expectedGeneration: 1 })).status,
  ).toBe(409);
});

it('rechecks a rotated project token inside the command that would retire a slot or cancel a creation', async () => {
  const h = await strictProject();
  const op = h.make();
  const nextToken = randomBytes(32).toString('base64url');
  const rotate = () =>
    writeFile(
      h.policy,
      JSON.stringify({
        version: 2,
        projects: [
          { ...h.strict, tokenHash: createHash('sha256').update(nextToken).digest('hex') },
          h.projects[1],
        ],
      }),
    );
  await h.call(h.a, 'GET', h.base + '/creation-slot');
  const cancel = ControlPlane.prototype.cancelCreation;
  const trackCancel = vi
    .spyOn(ControlPlane.prototype, 'cancelCreation')
    .mockImplementationOnce(async function (this: ControlPlane, ...args) {
      await rotate();
      return cancel.apply(this, args);
    });
  try {
    expect((await h.call(h.a, 'PUT', op.path + '/cancellation', op.body)).status).toBe(403);
  } finally {
    trackCancel.mockRestore();
  }
  expect((await h.call(nextToken, 'GET', op.path)).status).toBe(404);
  await h.setPolicy();
  const advance = ControlPlane.prototype.advanceCreationSlot;
  const trackAdvance = vi
    .spyOn(ControlPlane.prototype, 'advanceCreationSlot')
    .mockImplementationOnce(async function (this: ControlPlane, ...args) {
      await rotate();
      return advance.apply(this, args);
    });
  try {
    expect(
      (await h.call(h.a, 'POST', h.base + '/creation-slot/advance', { expectedGeneration: 1 }))
        .status,
    ).toBe(403);
  } finally {
    trackAdvance.mockRestore();
  }
  expect((await h.call(nextToken, 'GET', h.base + '/creation-slot')).data.slotGeneration).toBe(1);
});
