import { afterEach, describe, expect, it } from 'vitest';

import { parseSubnetPool } from '../config.js';
import { ContainerRuntime } from '../runtime/container/backend.js';
import { EngineClient } from '../runtime/container/engine-client.js';
import { parseResolvers } from '../runtime/container/guard.js';
import { MAINTENANCE_HELPER } from '../runtime/container/maintenance-helper.js';
import { RuntimePortError, type IUnitSpec } from '../runtime/port.js';
import {
  describeRuntimePortContract,
  TEST_IMAGE_ID,
  TEST_MAINTENANCE_KEY,
  unitSpecFor,
} from '../runtime/testing/contract.js';
import { manualClock, untimedEngine } from './container-test-clock.js';
import { FakeEngine } from './fake-engine.js';
import { cleanTempDirs } from './harness.js';

const INSTALL = 'abcdef01';
const OLD_ID = `sha256:${'2'.repeat(64)}`;
const KEY = 'sk-unit-secret-4c9e1d7a02';
const SLOTS: Record<string, number> = { alpha: 0, beta: 1, nobody: 2, gamma: 3 };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const POOL = parseSubnetPool('10.200.0.0/16');
if (typeof POOL === 'string') throw new Error(POOL);

const engines: FakeEngine[] = [];

async function newEngine(): Promise<FakeEngine> {
  const fake = new FakeEngine();
  await fake.listen();
  fake.resolvConf = 'nameserver 192.0.2.53\nnameserver 127.0.0.11\n';
  engines.push(fake);
  return fake;
}

function runtimeOn(
  fake: FakeEngine,
  extra: Partial<ConstructorParameters<typeof ContainerRuntime>[0]> = {},
): ContainerRuntime {
  return new ContainerRuntime({
    engine: untimedEngine(fake),
    installId: INSTALL,
    subnetPool: POOL as Exclude<typeof POOL, string>,
    guardImage: 'guard:test',
    maintenanceKey: TEST_MAINTENANCE_KEY,
    ...manualClock(),
    ...extra,
  });
}

function spec(account: string, overrides: Partial<IUnitSpec> = {}): IUnitSpec {
  return unitSpecFor(account, {
    installId: INSTALL,
    subnetSlot: SLOTS[account] ?? 5,
    provider: { type: 'openai', model: 'm', baseUrl: 'https://models.example.test/v1' },
    ...overrides,
  });
}

afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.close()));
  await cleanTempDirs();
});

// The shared behaviour of every backend, here against an engine that lives in this process.
describeRuntimePortContract(
  'container backend over a fake engine',
  async () => runtimeOn(await newEngine()),
  {
    makeUnverified: async () => {
      const fake = await newEngine();
      fake.guardApplyFailure = { code: 1, output: 'Error: Operation not supported' };
      return runtimeOn(fake);
    },
    specFor: spec,
  },
);

it('waits for detached guest execution to exit before distinguishing busy from drained, and gives up at its bound', async () => {
  const fake = await newEngine();
  const runtime = runtimeOn(fake);
  const unit = spec('alpha', {
    release: {
      id: 'basic@1',
      contract: 'basic-v1',
      stateSchema: 'basic-v1',
      imageId: TEST_IMAGE_ID,
    },
    releaseRevision: 'first',
  });
  await runtime.provision(unit);
  await runtime.start(unit, { agentToken: 'synthetic-private-agent-key' });
  fake.execStates = [
    { Running: true, ExitCode: 0 },
    { Running: false, ExitCode: 2 },
  ];
  await expect(
    runtime.releaseFence(unit, '12345678-1234-4234-9234-123456789abc', 'drain'),
  ).rejects.toMatchObject({ code: 'busy' });
  expect(fake.requests.filter((r) => r.path === '/exec/release-command/json')).toHaveLength(2);
  expect(fake.requests.find((r) => r.path === '/exec/release-command/start')?.body).toMatchObject({
    Detach: true,
  });
  fake.execStates = [
    { Running: true, ExitCode: 0 },
    { Running: false, ExitCode: 0 },
  ];
  await runtime.releaseFence(unit, '12345678-1234-4234-9234-123456789abc', 'resume');

  fake.requests.length = 0;
  fake.execStates = Array.from({ length: 1_000 }, () => ({ Running: true, ExitCode: 0 }));
  await expect(
    runtime.releaseFence(unit, '12345678-1234-4234-9234-123456789abc', 'drain'),
  ).rejects.toThrow(/did not finish in time/u);
  expect(fake.requests.filter((r) => r.path === '/exec/release-command/json')).toHaveLength(200);
});

it('binds readiness to the observed process start, runtime configuration and credentials', async () => {
  const fake = await newEngine();
  const runtime = runtimeOn(fake);
  const unit = spec('alpha', {
    release: {
      id: 'basic@1',
      contract: 'basic-v1',
      stateSchema: 'basic-v1',
      imageId: TEST_IMAGE_ID,
    },
    releaseRevision: 'first',
  });
  const secrets = { modelApiKey: 'first-key', agentToken: 'synthetic-agent-credential' };
  await runtime.provision(unit);
  await runtime.start(unit, secrets);
  const first = await runtime.inspectBasicGeneration(unit, secrets);
  fake.unitStartedAt = '2026-01-01T00:00:00.000000002Z';
  const restarted = await runtime.inspectBasicGeneration(unit, secrets);
  expect(restarted.containerId).toBe(first.containerId);
  expect(restarted.startedAt).not.toBe(first.startedAt);
  await expect(
    runtime.inspectBasicGeneration(unit, { ...secrets, modelApiKey: 'replacement' }),
  ).rejects.toMatchObject({ code: 'busy' });
  await expect(
    runtime.inspectBasicGeneration(unit, { ...secrets, agentToken: 'replacement' }),
  ).rejects.toMatchObject({ code: 'busy' });
  await expect(
    runtime.inspectBasicGeneration({ ...unit, providerRevision: 'new' }, secrets),
  ).rejects.toMatchObject({ code: 'busy' });
  await expect(
    runtime.inspectBasicGeneration(
      { ...unit, provider: { ...unit.provider, model: 'other' } },
      secrets,
    ),
  ).rejects.toMatchObject({ code: 'busy' });
  fake.unitStartedAt = '2026-02-31T00:00:00Z';
  await expect(runtime.inspectBasicGeneration(unit, secrets)).rejects.toMatchObject({
    code: 'busy',
  });
});

const VM = 'io.containerd.kata.v2';

async function vmEngine(): Promise<FakeEngine> {
  const fake = await newEngine();
  fake.vmRuntimeName = VM;
  return fake;
}

describeRuntimePortContract(
  'vm backend over a fake engine',
  async () => runtimeOn(await vmEngine(), { vmRuntime: VM }),
  {
    makeUnverified: async () => {
      const fake = await vmEngine();
      fake.guestKernel = fake.kernelVersion;
      return runtimeOn(fake, { vmRuntime: VM });
    },
    specFor: spec,
  },
);

async function started(
  extra: Partial<ConstructorParameters<typeof ContainerRuntime>[0]> = {},
): Promise<{ fake: FakeEngine; runtime: ContainerRuntime }> {
  const fake = await newEngine();
  const runtime = runtimeOn(fake, extra);
  await runtime.provision(spec('alpha'));
  await runtime.start(spec('alpha'), { modelApiKey: KEY });
  return { fake, runtime };
}

const NAME = `pah-${INSTALL}-alpha`;

describe('the unit as the engine is asked to build it', () => {
  it('hardens and limits the container in every field', async () => {
    const { fake } = await started();
    const body = fake.container(NAME) as Record<string, any>;
    expect(body.Image).toBe(TEST_IMAGE_ID);
    expect(body).not.toHaveProperty('User'); // the image's own user, never root
    expect(body).not.toHaveProperty('ExposedPorts');
    const host = body.HostConfig;
    expect(host.Privileged).toBe(false);
    expect(host.CapDrop).toEqual(['ALL']);
    expect(host).not.toHaveProperty('CapAdd');
    expect(host.SecurityOpt).toEqual(['no-new-privileges:true']);
    expect(host.ReadonlyRootfs).toBe(true);
    expect(host.Tmpfs).toEqual({ '/tmp': 'rw,nosuid,nodev,size=256m' });
    expect(host.Mounts).toEqual([
      { Type: 'volume', Source: `${NAME}-state`, Target: '/home/node/.personal' },
    ]);
    expect(host).not.toHaveProperty('Binds');
    expect(host.PublishAllPorts).toBe(false);
    expect(host.PortBindings).toEqual({});
    expect(host.Memory).toBe(512 * 1024 * 1024);
    expect(host.MemorySwap).toBe(host.Memory); // no swap
    expect(host.NanoCpus).toBe(1_000_000_000);
    expect(host.PidsLimit).toBe(128);
    expect(host.LogConfig).toEqual({
      Type: 'json-file',
      Config: { 'max-size': '10m', 'max-file': '3' },
    });
    expect(host.RestartPolicy).toEqual({ Name: 'no' });
    expect(host.NetworkMode).toBe(NAME);
    expect(host).not.toHaveProperty('PidMode');
    expect(host).not.toHaveProperty('Devices');
    expect(host).not.toHaveProperty('Runtime');
  });

  it('gives the unit a static address on its own network and a healthcheck on the app', async () => {
    const { fake } = await started();
    const body = fake.container(NAME) as Record<string, any>;
    expect(body.NetworkingConfig.EndpointsConfig[NAME].IPAMConfig.IPv4Address).toBe('10.200.0.2');
    expect(body.Env).toContain('PERSONAL_AGENT_INGRESS_ADDR=10.200.0.2');
    expect(body.Healthcheck.Test.slice(0, 3)).toEqual(['CMD', 'node', '-e']);
    expect(body.Healthcheck.Test[3]).toContain("path:'/'");
    expect(body.Healthcheck.Test[3]).toContain('7360');
    expect(body.Healthcheck.Interval).toBeGreaterThan(0);
    expect(body.Healthcheck.Retries).toBeGreaterThan(0);
  });

  it('creates a /29 bridge of its own, IPv4 only, with no traffic between containers', async () => {
    const { fake } = await started();
    expect(fake.network(NAME)).toMatchObject({
      Driver: 'bridge',
      EnableIPv6: false,
      Internal: false,
      CheckDuplicate: true,
      IPAM: { Config: [{ Subnet: '10.200.0.0/29', Gateway: '10.200.0.1' }] },
      Options: {
        'com.docker.network.bridge.name': 'pahabcdef000',
        'com.docker.network.bridge.enable_icc': 'false',
        'com.docker.network.bridge.enable_ip_masquerade': 'true',
      },
    });
  });

  it('puts the next account on the next /29 and a bridge name of its own', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha'));
    await runtime.provision(spec('beta'));
    expect(fake.network(`pah-${INSTALL}-beta`)).toMatchObject({
      IPAM: { Config: [{ Subnet: '10.200.0.8/29', Gateway: '10.200.0.9' }] },
      Options: { 'com.docker.network.bridge.name': 'pahabcdef001' },
    });
    expect((await runtime.inspect('beta')).endpoints.host).toBe('10.200.0.10');
  });

  it('prefixes every object with the install id and labels it for listing', async () => {
    const { fake } = await started();
    const labels = {
      'robota.personal-agent-host.install': INSTALL,
      'robota.personal-agent-host.account': 'alpha',
      'robota.personal-agent-host.slot': '0',
      'robota.personal-agent-host.kind': 'unit',
    };
    expect(fake.containerNames()).toEqual([NAME]);
    expect(fake.networkNames()).toEqual([NAME]);
    expect(fake.volumeNames()).toEqual([`${NAME}-state`]);
    expect(fake.container(NAME)?.Labels).toEqual({
      ...labels,
      'robota.personal-agent-host.generation': expect.stringMatching(UUID),
      'robota.personal-agent-host.provider-revision': '',
      'com.docker.compose.project': '',
      'com.docker.compose.service': '',
      'com.docker.compose.version': '',
    });
    expect(fake.network(NAME)?.Labels).toEqual(labels);
    expect(fake.volume(`${NAME}-state`)).toEqual(labels);
  });

  it('tells the agent the provider, the public address and the name of the key variable', async () => {
    const { fake } = await started();
    const env = fake.container(NAME)?.Env as string[];
    expect(env).toEqual(
      expect.arrayContaining([
        'PERSONAL_AGENT_PUBLIC_URL=https://alpha.agents.example.test',
        'PERSONAL_AGENT_PROVIDER=openai',
        'PERSONAL_AGENT_MODEL=m',
        'PERSONAL_AGENT_BASE_URL=https://models.example.test/v1',
        'PERSONAL_AGENT_API_KEY_ENV=PERSONAL_AGENT_MODEL_API_KEY',
      ]),
    );
  });

  it('reports the unit running and healthy at its own address and the agent ports', async () => {
    const { runtime } = await started();
    expect(await runtime.inspect('alpha')).toEqual({
      account: 'alpha',
      state: 'running',
      healthy: true,
      endpoints: { host: '10.200.0.2', guiPort: 7360, wsPort: 7361 },
      generation: expect.stringMatching(UUID),
      imageId: TEST_IMAGE_ID,
      keyConfigured: true,
    });
  });
});

describe('secrets', () => {
  it('reach the engine only inside the unit container environment, at start', async () => {
    const { fake } = await started();
    const bodies = fake.requests.filter((r) => JSON.stringify(r.body ?? null).includes(KEY));
    expect(bodies.map((r) => `${r.method} ${r.path}`)).toEqual(['POST /containers/create']);
    const env = fake.container(NAME)?.Env as string[];
    expect(env).toContain(`PERSONAL_AGENT_MODEL_API_KEY=${KEY}`);
    expect(JSON.stringify([fake.network(NAME), fake.volume(`${NAME}-state`)])).not.toContain(KEY);
    // The key is in no path, query or label either.
    expect(fake.requests.map((r) => r.path).join(' ')).not.toContain(KEY);
  });

  it('leave with the container at stop, so a stopped unit holds none', async () => {
    const { fake, runtime } = await started();
    await runtime.stop('alpha');
    expect(fake.containerNames()).toEqual([]);
    expect(JSON.stringify(fake.requests.slice(-4))).not.toContain(KEY);
    expect(await runtime.inspect('alpha')).toMatchObject({
      state: 'stopped',
      keyConfigured: false,
    });
  });

  it('are absent from every answer', async () => {
    const { runtime } = await started();
    const shown = JSON.stringify([
      await runtime.describe(),
      await runtime.inspect('alpha'),
      await runtime.list(),
      await runtime.accessCode(spec('alpha')),
    ]);
    expect(shown).not.toContain(KEY);
  });

  it('are scrubbed from an error an engine returns, and the half-made container is removed', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha'));
    await runtime.describe(); // the guard is applied, so the next failure is the unit's own
    fake.failNext(
      /POST \/containers\/pah-abcdef01-alpha\/start/u,
      500,
      `cannot start with ${KEY} set`,
    );
    const error = (await runtime
      .start(spec('alpha'), { modelApiKey: KEY })
      .catch((e: unknown) => e)) as RuntimePortError;
    expect(error).toBeInstanceOf(RuntimePortError);
    expect(error.code).toBe('failed');
    expect(error.message).not.toContain(KEY);
    expect(error.message).toContain('[redacted]');
    expect(fake.containerNames()).toEqual([]);
  });

  it('are absent from the error of a failed create', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha'));
    await runtime.describe();
    fake.failNext(
      /POST \/containers\/create name=pah-abcdef01-alpha/u,
      400,
      `bad env PERSONAL_AGENT_MODEL_API_KEY=${KEY}`,
    );
    const error = (await runtime
      .start(spec('alpha'), { modelApiKey: KEY })
      .catch((e: unknown) => e)) as Error;
    expect(error.message).not.toContain(KEY);
  });
});

describe('rollback', () => {
  it('leaves nothing when the volume cannot be created', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    fake.failNext(/POST \/volumes\/create/u, 500, 'disk full');
    await expect(runtime.provision(spec('alpha'))).rejects.toMatchObject({ code: 'failed' });
    expect(fake.hasObjects()).toBe(false);
  });

  it('removes the volume it made when the network cannot be created', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    fake.failNext(/POST \/networks\/create/u, 500, 'no bridge');
    await expect(runtime.provision(spec('alpha'))).rejects.toThrow(/no bridge/u);
    expect(fake.hasObjects()).toBe(false);
  });

  it('keeps a volume that existed before when a later step fails', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha'));
    await runtime.destroy('alpha');
    await runtime.provision(spec('alpha'));
    // Re-provisioning is idempotent and removes nothing it did not create.
    fake.failNext(/GET \/networks\/pah-/u, 500, 'engine hiccup');
    await expect(runtime.provision(spec('alpha'))).rejects.toThrow();
    expect(fake.volumeNames()).toEqual([`${NAME}-state`]);
    expect(fake.networkNames()).toEqual([NAME]);
  });

  it('refuses a subnet that overlaps a network the engine already has', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await new EngineClient({ endpoint: fake.endpoint }).json('POST', '/networks/create', {
      body: { Name: 'other', IPAM: { Config: [{ Subnet: '10.200.0.0/24' }] } },
    });
    const error = (await runtime.provision(spec('alpha')).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(/overlaps the engine network other/u);
    expect(fake.volumeNames()).toEqual([]);
  });

  describe('host routes', () => {
    it('refuses a subnet that overlaps a route of the engine host, creating nothing', async () => {
      const fake = await newEngine();
      fake.hostRoutes = [{ iface: 'eth1', cidr: '10.200.0.0/16' }];
      const runtime = runtimeOn(fake);
      const error = (await runtime
        .provision(spec('alpha'))
        .catch((e: unknown) => e)) as RuntimePortError;
      expect(error.code).toBe('failed');
      expect(error.message).toMatch(
        /overlaps a route of the engine host \(10\.200\.0\.0\/16 on eth1\)/u,
      );
      expect(fake.hasObjects()).toBe(false);
    });

    it('refuses a narrower route inside the subnet as well', async () => {
      const fake = await newEngine();
      fake.hostRoutes = [{ iface: 'tun0', cidr: '10.200.0.4/32' }];
      await expect(runtimeOn(fake).provision(spec('alpha'))).rejects.toThrow(
        /10\.200\.0\.4\/32 on tun0/u,
      );
      expect(fake.hasObjects()).toBe(false);
    });

    it('accepts a subnet no route touches, whatever else the host routes', async () => {
      const fake = await newEngine();
      fake.hostRoutes = [
        { iface: 'eth0', cidr: '192.168.1.0/24' },
        { iface: 'docker0', cidr: '172.17.0.0/16' },
      ];
      await expect(runtimeOn(fake).provision(spec('alpha'))).resolves.toMatchObject({
        account: 'alpha',
      });
    });

    it('ignores the routes of its own bridges', async () => {
      const fake = await newEngine();
      const runtime = runtimeOn(fake);
      await runtime.provision(spec('alpha'));
      // The bridge of alpha now carries a route for its own subnet; beta must still be provisioned.
      fake.hostRoutes = [{ iface: 'pahabcdef000', cidr: '10.200.0.0/29' }];
      await expect(runtime.provision(spec('beta'))).resolves.toMatchObject({ account: 'beta' });
    });

    it('refuses when the routes cannot be read, creating nothing', async () => {
      const fake = await newEngine();
      fake.routesFailure = 1;
      await expect(runtimeOn(fake).provision(spec('alpha'))).rejects.toThrow(
        /routes of the engine host/u,
      );
      expect(fake.hasObjects()).toBe(false);
    });

    it('does not ask again for an account whose network already exists', async () => {
      const fake = await newEngine();
      const runtime = runtimeOn(fake);
      await runtime.provision(spec('alpha'));
      fake.routesFailure = 1;
      await expect(runtime.provision(spec('alpha'))).resolves.toMatchObject({ account: 'alpha' });
    });
  });

  it('carries on the engine refusal of an overlap it detects itself', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    fake.failNext(
      /POST \/networks\/create/u,
      403,
      'Pool overlaps with other one on this address space',
    );
    await expect(runtime.provision(spec('alpha'))).rejects.toThrow(/Pool overlaps/u);
    expect(fake.hasObjects()).toBe(false);
  });

  it('refuses a network of the account that is on another subnet', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha'));
    await expect(runtime.provision(spec('alpha', { subnetSlot: 9 }))).rejects.toThrow(
      /expected 10\.200\.0\.72\/29/u,
    );
  });

  it('removes the container when the start call fails', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha'));
    fake.failNext(/POST \/containers\/pah-abcdef01-alpha\/start/u, 500, 'oci runtime error');
    await expect(runtime.start(spec('alpha'), {})).rejects.toThrow(/oci runtime error/u);
    expect(fake.containerNames()).toEqual([]);
    expect((await runtime.inspect('alpha')).state).toBe('stopped');
  });

  it('removes the container when the create call fails after a stale one was cleared', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha'));
    fake.failNext(
      /POST \/containers\/create name=pah-abcdef01-alpha/u,
      404,
      `No such image: ${TEST_IMAGE_ID}`,
    );
    await expect(runtime.start(spec('alpha'), {})).rejects.toThrow(/No such image/u);
    expect(fake.containerNames()).toEqual([]);
  });

  it('removes a unit that never becomes healthy', async () => {
    const fake = await newEngine();
    fake.healthyAfterPolls = Number.POSITIVE_INFINITY;
    const runtime = runtimeOn(fake, { readyTimeoutMs: 60, pollMs: 20 });
    await runtime.provision(spec('alpha'));
    await expect(runtime.start(spec('alpha'), {})).rejects.toThrow(/did not become healthy/u);
    const calls = fake.requests.map((r) => `${r.method} ${r.path}`);
    const from = calls.indexOf(`POST /containers/${NAME}/start`);
    const to = calls.indexOf(`POST /containers/${NAME}/stop`);
    expect(calls.slice(from + 1, to)).toEqual(Array(4).fill(`GET /containers/${NAME}/json`));
    expect(fake.containerNames()).toEqual([]);
  });

  it('removes a unit that exits while starting and says how', async () => {
    const fake = await newEngine();
    fake.startExit = 3;
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha'));
    await expect(runtime.start(spec('alpha'), {})).rejects.toThrow(/exit code 3/u);
    expect(fake.containerNames()).toEqual([]);
  });

  it('does not report a destroy that left something behind as done', async () => {
    const { fake, runtime } = await started();
    fake.failNext(/DELETE \/volumes\//u, 500, 'volume busy');
    await expect(runtime.destroy('alpha')).rejects.toThrow(/volume busy|left volume/u);
    fake.failNext(/DELETE \/containers\//u, 500, 'cannot kill');
    await expect(runtime.destroy('alpha')).rejects.toThrow(/cannot kill/u);
  });

  it('verifies the engine holds nothing of the unit after destroy', async () => {
    const { fake, runtime } = await started();
    await runtime.destroy('alpha');
    expect(fake.hasObjects()).toBe(false);
    // It looked by label, not by the names it expected.
    for (const path of ['/containers/json', '/volumes', '/networks']) {
      expect(
        fake.requests.some((r) => r.method === 'GET' && r.path === path && r.body === undefined),
      ).toBe(true);
    }
  });
});

describe('lifecycle', () => {
  it('stops a unit and keeps its volume and network', async () => {
    const { fake, runtime } = await started();
    await runtime.stop('alpha');
    expect(fake.containerNames()).toEqual([]);
    expect(fake.volumeNames()).toHaveLength(1);
    expect(fake.networkNames()).toHaveLength(1);
  });

  it('accepts a stop when the engine reports the container already stopped, and a repeated stop', async () => {
    const { fake, runtime } = await started();
    fake.crash(NAME);
    await runtime.stop('alpha');
    expect(fake.requests.some((r) => /^\/containers\/[^/]+\/stop$/u.test(r.path))).toBe(true);
    expect(fake.containerNames()).toEqual([]);
    await runtime.stop('alpha');
    expect(fake.volumeNames()).toHaveLength(1);
  });

  it('starts a stopped unit again with the same address and access code', async () => {
    const { runtime } = await started();
    const code = (await runtime.accessCode(spec('alpha'))).code;
    await runtime.stop('alpha');
    expect((await runtime.accessCode(spec('alpha'))).code).toBe(code);
    const again = await runtime.start(spec('alpha'), { modelApiKey: KEY });
    expect(again.endpoints.host).toBe('10.200.0.2');
    expect((await runtime.accessCode(spec('alpha'))).code).toBe(code);
  });

  it('leaves a unit that is already running as it is', async () => {
    const { fake, runtime } = await started();
    await runtime.start(spec('alpha'), { modelApiKey: KEY });
    expect(
      fake.requests.filter(
        (r) =>
          r.path === '/containers/create' &&
          r.body?.Labels?.['robota.personal-agent-host.kind'] === 'unit',
      ),
    ).toHaveLength(1);
  });

  it('replaces a unit that exited on its own', async () => {
    const { fake, runtime } = await started();
    fake.crash(NAME, 137);
    expect(await runtime.inspect('alpha')).toMatchObject({ state: 'exited', healthy: false });
    await runtime.start(spec('alpha'), { modelApiKey: KEY });
    expect(await runtime.inspect('alpha')).toMatchObject({ state: 'running', healthy: true });
    expect(fake.containerNames()).toEqual([NAME]);
  });

  it('reads the access code from the volume with a throwaway container that has no network and no write access', async () => {
    const { fake, runtime } = await started();
    await runtime.accessCode(spec('alpha'));
    const helper = fake.requests
      .filter(
        (r) =>
          r.path === '/containers/create' &&
          r.body?.Labels?.['robota.personal-agent-host.kind'] === 'helper',
      )
      .at(-1)?.body;
    expect(helper?.Entrypoint).toEqual(['cat', '/state/server-access-code']);
    expect(helper?.HostConfig).toMatchObject({
      NetworkMode: 'none',
      CapDrop: ['ALL'],
      ReadonlyRootfs: true,
      Mounts: [{ Type: 'volume', Source: `${NAME}-state`, Target: '/state', ReadOnly: true }],
    });
    expect(helper?.Image).toBe(TEST_IMAGE_ID);
    expect(fake.containerNames()).toEqual([NAME]); // the helper is gone
  });

  it('lists every unit of this install, recorded or not, and no one else’s', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha'));
    await runtime.provision(spec('beta'));
    // A stray volume with this install's labels and nothing else.
    const client = new EngineClient({ endpoint: fake.endpoint });
    await client.json('POST', '/volumes/create', {
      body: {
        Name: `pah-${INSTALL}-stray-state`,
        Labels: {
          'robota.personal-agent-host.install': INSTALL,
          'robota.personal-agent-host.account': 'stray',
          'robota.personal-agent-host.slot': '7',
        },
      },
    });
    // Another install's unit on the same engine.
    await runtimeOn(fake, { installId: '12345678' }).provision(
      spec('alpha', { installId: '12345678', subnetSlot: 20 }),
    );
    expect((await runtime.list()).map((u) => u.account)).toEqual(['alpha', 'beta', 'stray']);
  });

  it('still lists a unit whose slot lies outside the current pool, so it can be stopped', async () => {
    const { fake, runtime } = await started();
    const client = new EngineClient({ endpoint: fake.endpoint });
    await client.json('POST', '/volumes/create', {
      body: {
        Name: `pah-${INSTALL}-old-state`,
        Labels: {
          'robota.personal-agent-host.install': INSTALL,
          'robota.personal-agent-host.account': 'old',
          'robota.personal-agent-host.slot': '99999',
        },
      },
    });
    const listed = await runtime.list();
    expect(listed.map((u) => u.account)).toEqual(['alpha', 'old']);
    expect(listed[0]).toMatchObject({ state: 'running' });
    expect(listed[1]).toMatchObject({ state: 'stopped', endpoints: { host: '' } });
    await expect(runtime.inspect('old')).rejects.toMatchObject({ code: 'failed' });
  });

  it('stops a running unit whose slot lies outside the current pool', async () => {
    const fake = await newEngine();
    const wide = runtimeOn(fake);
    await wide.provision(spec('alpha', { subnetSlot: 100 }));
    await wide.start(spec('alpha', { subnetSlot: 100 }), { modelApiKey: KEY });
    const narrowPool = parseSubnetPool('10.200.0.0/24');
    if (typeof narrowPool === 'string') throw new Error(narrowPool);
    const narrow = runtimeOn(fake, { subnetPool: narrowPool });
    const listed = await narrow.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      account: 'alpha',
      state: 'running',
      endpoints: { host: '' },
    });
    await narrow.stop('alpha');
    expect((await narrow.list())[0]).toMatchObject({ state: 'stopped' });
    await expect(narrow.stop('nobody')).rejects.toMatchObject({ code: 'unknown-account' });
  });

  it('refuses a unit of another install or one outside the pool', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await expect(runtime.provision(spec('alpha', { installId: '12345678' }))).rejects.toMatchObject(
      {
        code: 'invalid-spec',
      },
    );
    await expect(runtime.provision(spec('alpha', { subnetSlot: 99_999 }))).rejects.toMatchObject({
      code: 'invalid-spec',
    });
    expect(fake.hasObjects()).toBe(false);
  });

  it('turns an engine that cannot be reached into a typed failure', async () => {
    const runtime = new ContainerRuntime({
      engine: new EngineClient({ endpoint: 'unix:///tmp/pah-no-such-engine.sock' }),
      installId: INSTALL,
      subnetPool: POOL as Exclude<typeof POOL, string>,
      guardImage: 'guard:test',
      maintenanceKey: TEST_MAINTENANCE_KEY,
    });
    await expect(runtime.list()).rejects.toMatchObject({ code: 'failed' });
    expect((await runtime.describe()).guard.state).toBe('unverified');
  });
});

describe('the guard as the backend uses it', () => {
  it('applies the guard before the first start and checks it before every later one', async () => {
    const { fake, runtime } = await started();
    const helpers = (first: string): number =>
      fake.requests.filter(
        (r) =>
          r.path === '/containers/create' &&
          (r.body?.Entrypoint as string[] | undefined)?.[0] === first,
      ).length;
    expect(helpers('sh')).toBe(1);
    const listed = helpers('nft');
    await runtime.stop('alpha');
    await runtime.start(spec('alpha'), {});
    expect(helpers('sh')).toBe(1); // still intact, so not reapplied
    expect(helpers('nft')).toBe(listed + 1); // but read back before this start
  });

  it('runs the firewall helper on the host network with the one capability it needs', async () => {
    const { fake } = await started();
    const apply = fake.requests.find(
      (r) =>
        r.path === '/containers/create' &&
        (r.body?.Entrypoint as string[] | undefined)?.join(' ').includes('nft -f'),
    )?.body;
    expect(apply?.Image).toBe('guard:test');
    expect(apply?.HostConfig).toMatchObject({
      NetworkMode: 'host',
      Privileged: false,
      CapDrop: ['ALL'],
      CapAdd: ['NET_ADMIN'],
      ReadonlyRootfs: true,
      SecurityOpt: ['no-new-privileges:true'],
    });
    expect(apply?.Entrypoint?.join(' ')).toContain('inet pah_abcdef01');
    expect(fake.guardRules).toContain('table inet pah_abcdef01 {');
  });

  it('allows DNS only to the resolvers it finds, without the loopback ones', async () => {
    const { fake } = await started();
    expect(fake.guardRules).toContain('ip daddr { 192.0.2.53 } accept');
    expect(fake.guardRules).not.toContain('127.0.0.11');
  });

  it('uses the resolvers it is told when it is told', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake, { resolvers: ['10.9.9.9'] });
    await runtime.provision(spec('alpha'));
    await runtime.start(spec('alpha'), {});
    expect(fake.guardRules).toContain('{ 10.9.9.9 }');
    expect(
      fake.requests.some(
        (r) => (r.body?.Entrypoint as string[] | undefined)?.join(' ') === 'cat /etc/resolv.conf',
      ),
    ).toBe(false);
  });

  it('reads nameservers from a resolver file', () => {
    expect(
      parseResolvers(
        '# c\nsearch x\nnameserver 8.8.8.8\nnameserver 127.0.0.53\nnameserver ::1\nnameserver 10.0.0.2\n',
      ),
    ).toEqual(['8.8.8.8', '10.0.0.2']);
  });

  it('reapplies a guard another firewall manager flushed, and tells when it cannot', async () => {
    const { fake, runtime } = await started();
    fake.flushGuard();
    expect((await runtime.describe()).guard.state).toBe('verified');
    expect(fake.guardRules).toBeDefined();
    fake.tamperGuard();
    expect((await runtime.describe()).guard.state).toBe('verified');
    expect(fake.guardRules).not.toContain('# edited');

    fake.flushGuard();
    fake.guardApplyFailure = { code: 1, output: 'Error: Operation not supported' };
    const description = await runtime.describe();
    expect(description.guard.state).toBe('unverified');
    expect(description.guard.detail).toMatch(/cannot apply the guard: .*Operation not supported/u);
  });

  it('verifies the guard without reapplying it, and says so when it went missing', async () => {
    const { fake, runtime } = await started();
    const verify = async () => (await runtime.describe({ repair: false })).guard;
    expect((await verify()).state).toBe('verified');
    fake.flushGuard();
    const missing = await verify();
    expect(missing).toMatchObject({ state: 'unverified', detail: 'the guard table is missing' });
    expect(fake.guardRules).toBeUndefined();
    // The repairing check puts it back, and the verify-only one then agrees.
    expect((await runtime.describe()).guard.state).toBe('verified');
    expect((await verify()).state).toBe('verified');
    fake.tamperGuard();
    expect((await verify()).detail).toMatch(/differs/u);
    expect(fake.guardRules).toContain('# edited');
  });

  it('refuses to start while the guard cannot be applied, and starts nothing', async () => {
    const fake = await newEngine();
    fake.guardApplyFailure = { code: 1, output: 'Error: Could not process rule' };
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha'));
    await expect(runtime.start(spec('alpha'), { modelApiKey: KEY })).rejects.toMatchObject({
      code: 'guard-unverified',
    });
    expect(fake.containerNames()).toEqual([]);
    expect(JSON.stringify(fake.requests)).not.toContain(KEY);
  });

  it('treats a guard it did not apply itself as unverified until it has applied it', async () => {
    const fake = await newEngine();
    fake.guardRules = '# left by an earlier process';
    const runtime = runtimeOn(fake);
    expect((await runtime.describe()).guard.state).toBe('verified');
    expect(fake.guardRules).toContain('table inet pah_abcdef01 {');
  });

  it('applies one guard at a time when asked at once', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await Promise.all([runtime.describe(), runtime.describe(), runtime.describe()]);
    const applies = fake.requests.filter(
      (r) =>
        r.path === '/containers/create' &&
        (r.body?.Entrypoint as string[] | undefined)?.join(' ').includes('nft -f'),
    );
    expect(applies).toHaveLength(1);
  });

  it('describes the isolation it gives, including that it is for trusted accounts', async () => {
    const description = await runtimeOn(await newEngine()).describe();
    expect(description.backend).toBe('container');
    expect(description.isolation.join(' ')).toMatch(/trusted accounts only/u);
  });
});

describe('image identity', () => {
  it('resolves a reference to the engine image id through the image endpoint', async () => {
    const fake = await newEngine();
    fake.imageIds.set('personal-agent:local', `sha256:${'c'.repeat(64)}`);
    const runtime = runtimeOn(fake);
    expect(await runtime.resolveImage('personal-agent:local')).toBe(`sha256:${'c'.repeat(64)}`);
    expect(fake.requests.at(-1)).toMatchObject({
      method: 'GET',
      path: '/images/personal-agent:local/json',
    });
  });

  it('says to build the image when the engine does not have it', async () => {
    const fake = await newEngine();
    fake.images.add('other:image');
    await expect(runtimeOn(fake).resolveImage('personal-agent:local')).rejects.toThrow(
      /does not exist on the engine; build it first/u,
    );
  });

  it('starts the unit and runs the access-code helper from the id in the spec', async () => {
    const fake = await newEngine();
    const id = `sha256:${'d'.repeat(64)}`;
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha', { image: id }));
    await runtime.start(spec('alpha', { image: id }), {});
    expect(fake.container(NAME)?.Image).toBe(id);
    await runtime.accessCode(spec('alpha', { image: id }));
    const helper = fake.requests
      .filter(
        (r) =>
          r.path === '/containers/create' &&
          r.body?.Labels?.['robota.personal-agent-host.kind'] === 'helper',
      )
      .at(-1)?.body;
    expect(helper?.Image).toBe(id);
  });

  it('reads the access code although the image the volume was made for no longer exists', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha', { image: OLD_ID }));
    await runtime.start(spec('alpha', { image: OLD_ID }), {});
    const code = (await runtime.accessCode(spec('alpha', { image: OLD_ID }))).code;
    const current = `sha256:${'e'.repeat(64)}`;
    fake.images.add(current);
    expect((await runtime.accessCode(spec('alpha', { image: current }))).code).toBe(code);
  });

  it('puts no image label on the volume, so nothing can rely on a stale one', async () => {
    const { fake } = await started();
    expect(Object.keys(fake.volume(`${NAME}-state`) ?? {})).not.toContain(
      'robota.personal-agent-host.image',
    );
  });

  it('keeps the image alive with a retaining reference at start and lets go of it on release', async () => {
    const fake = await newEngine();
    const id = `sha256:${'f'.repeat(64)}`;
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha', { image: id }));
    await runtime.start(spec('alpha', { image: id }), {});
    expect(fake.requests).toContainEqual(
      expect.objectContaining({ method: 'POST', path: `/images/${id}/tag` }),
    );
    expect([...fake.retained]).toEqual([`pah-${INSTALL}-images:ffffffffffff`]);
    await runtime.releaseImage(id);
    expect([...fake.retained]).toEqual([]);
    await expect(runtime.releaseImage(id)).resolves.toBeUndefined();
  });

  it('refuses to start from an image the engine does not have', async () => {
    const fake = await newEngine();
    fake.images.add('guard:test');
    const runtime = runtimeOn(fake);
    await runtime.provision(spec('alpha'));
    await expect(
      runtime.start(spec('alpha', { image: `sha256:${'9'.repeat(64)}` }), {}),
    ).rejects.toThrow(/does not exist on the engine/u);
  });

  it('reports the image id of the container and replaces a running unit made from another image', async () => {
    const { fake, runtime } = await started();
    expect((await runtime.inspect('alpha')).imageId).toBe(TEST_IMAGE_ID);
    expect((await runtime.list())[0]?.imageId).toBe(TEST_IMAGE_ID);
    await runtime.start(spec('alpha', { image: OLD_ID }), { modelApiKey: KEY });
    expect(fake.container(NAME)?.Image).toBe(OLD_ID);
    expect((await runtime.inspect('alpha')).imageId).toBe(OLD_ID);
    expect((await runtime.inspect('alpha')).state).toBe('running');
  });

  it('refuses a spec whose image is not an id', async () => {
    const runtime = runtimeOn(await newEngine());
    await expect(
      runtime.provision(spec('alpha', { image: 'personal-agent:local' })),
    ).rejects.toMatchObject({
      code: 'invalid-spec',
    });
    await expect(
      runtime.start(spec('alpha', { image: 'personal-agent:local' }), {}),
    ).rejects.toMatchObject({
      code: 'invalid-spec',
    });
  });
});

describe('provider checks', () => {
  const candidate = spec('alpha', { providerRevision: 'ea6b8ca2-6ae3-4a38-a29e-fddd172989bf' });
  const probeName = `${NAME}_provider_probe`;
  const probePath = `/containers/${probeName}`;
  const secrets = { modelApiKey: KEY };
  const labels = {
    'robota.personal-agent-host.install': INSTALL,
    'robota.personal-agent-host.account': 'alpha',
    'robota.personal-agent-host.kind': 'provider-probe',
  };

  it('checks the exact image and key in the guarded account network using only scratch state', async () => {
    const { fake, runtime } = await started();
    const volume = fake.volumeFiles(`${NAME}-state`);
    volume?.set('notes.md', 'account state');
    await runtime.stop('alpha');
    const from = fake.requests.length;
    await expect(runtime.verifyProvider(candidate, secrets)).resolves.toBeUndefined();

    const calls = fake.requests.slice(from);
    const probe = calls.find((r) => r.query.name === probeName);
    expect(probe?.body).toMatchObject({
      Image: candidate.image,
      Labels: {
        ...labels,
        'robota.personal-agent-host.provider-revision': candidate.providerRevision,
      },
      Entrypoint: ['tini', '--', 'personal-agent', 'check-provider'],
      Cmd: [],
      Healthcheck: { Test: ['NONE'] },
      HostConfig: {
        NetworkMode: NAME,
        LogConfig: { Type: 'none' },
        PublishAllPorts: false,
        PortBindings: {},
        Privileged: false,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges:true'],
        ReadonlyRootfs: true,
        RestartPolicy: { Name: 'no' },
      },
      NetworkingConfig: {
        EndpointsConfig: { [NAME]: { IPAMConfig: { IPv4Address: '10.200.0.2' } } },
      },
    });
    expect(probe?.body?.Env).toEqual([
      'PERSONAL_AGENT_PROVIDER=openai',
      'PERSONAL_AGENT_MODEL=m',
      'PERSONAL_AGENT_BASE_URL=https://models.example.test/v1',
      'PERSONAL_AGENT_API_KEY_ENV=PERSONAL_AGENT_MODEL_API_KEY',
      `PERSONAL_AGENT_MODEL_API_KEY=${KEY}`,
    ]);
    expect(probe?.body?.HostConfig?.Mounts).toEqual([
      {
        Type: 'tmpfs',
        Target: '/home/node/.personal',
        TmpfsOptions: { SizeBytes: 1024 ** 2, Mode: 0o700 },
      },
    ]);
    expect(calls.slice(-3).map(({ method, path, query }) => ({ method, path, query }))).toEqual([
      { method: 'POST', path: `${probePath}/start`, query: {} },
      { method: 'POST', path: `${probePath}/wait`, query: { condition: 'not-running' } },
      { method: 'DELETE', path: probePath, query: { force: '1', v: '1' } },
    ]);
    expect(fake.containerNames()).toEqual([]);
    expect(fake.volumeNames()).toEqual([`${NAME}-state`]);
    expect(fake.volumeFiles(`${NAME}-state`)?.get('notes.md')).toBe('account state');
  });

  it('refuses to check while a normal unit still owns the account network address', async () => {
    const { fake, runtime } = await started();
    await expect(runtime.verifyProvider(candidate, secrets)).rejects.toMatchObject({
      code: 'failed',
    });
    expect(fake.requests.some((r) => r.query.name === probeName)).toBe(false);
    expect(fake.containerNames()).toEqual([NAME]);
  });

  it('refuses to launch the provider check when the network guard cannot be restored', async () => {
    const { fake, runtime } = await started();
    await runtime.stop('alpha');
    fake.flushGuard();
    fake.guardApplyFailure = { code: 1, output: 'guard blocked' };
    await expect(runtime.verifyProvider(candidate, secrets)).rejects.toMatchObject({
      code: 'failed',
    });
    expect(fake.requests.some((r) => r.query.name === probeName)).toBe(false);
  });

  it('removes the probe after a nonzero exit or private engine error', async () => {
    const { fake, runtime } = await started();
    await runtime.stop('alpha');
    const result = { code: 'failed', message: 'The unit could not complete a provider check' };
    fake.providerProbeExit = 17;
    await expect(runtime.verifyProvider(candidate, secrets)).rejects.toMatchObject(result);
    expect(fake.containerNames()).toEqual([]);
    fake.failNext(new RegExp(`^POST ${probePath}/wait$`, 'u'), 500, KEY);
    await expect(runtime.verifyProvider(candidate, secrets)).rejects.toMatchObject(result);
    expect(fake.containerNames()).toEqual([]);
  });

  it('recovers only provider checks from its own install, preserving other containers and account state', async () => {
    const { fake, runtime } = await started();
    const engine = untimedEngine(fake);
    const create = (name: string, installId: string) =>
      engine.json<{ Id: string }>('POST', '/containers/create', {
        query: { name },
        body: {
          Image: candidate.image,
          Labels: { ...labels, 'robota.personal-agent-host.install': installId },
        },
      });
    const local = await create(probeName, INSTALL);
    const other = 'another-install-provider-probe';
    await create(other, '98765432');
    await engine.text('POST', `${probePath}/start`);

    await runtime.recoverProviderChecks();

    expect(fake.containerNames()).toEqual([NAME, other]);
    expect(fake.volumeNames()).toEqual([`${NAME}-state`]);
    expect(fake.requests.at(-1)).toMatchObject({
      method: 'DELETE',
      path: `/containers/${local.Id}`,
      query: { force: '1', v: '1' },
    });
  });

  it('can restore a revisionless unit from the same image', async () => {
    const { fake, runtime } = await started();
    await runtime.start(candidate, secrets);
    expect(await runtime.inspect('alpha')).toMatchObject({
      imageId: candidate.image,
      providerRevision: candidate.providerRevision,
      healthy: true,
    });
    await runtime.start(spec('alpha'), secrets);
    expect((await runtime.inspect('alpha')).providerRevision).toBeUndefined();
    expect(fake.container(NAME)?.Labels?.['robota.personal-agent-host.provider-revision']).toBe('');
  });
});

const RESOLVER_VOLUME = `pah-${INSTALL}-resolvers`;

async function vmStarted(
  extra: Partial<ConstructorParameters<typeof ContainerRuntime>[0]> = {},
): Promise<{ fake: FakeEngine; runtime: ContainerRuntime }> {
  const fake = await vmEngine();
  const runtime = runtimeOn(fake, { vmRuntime: VM, ...extra });
  await runtime.provision(spec('alpha'));
  await runtime.start(spec('alpha'), { modelApiKey: KEY });
  return { fake, runtime };
}

function createRequests(fake: FakeEngine, kind: string): number[] {
  return fake.requests.flatMap((r, index) =>
    r.path === '/containers/create' && r.body?.Labels?.['robota.personal-agent-host.kind'] === kind
      ? [index]
      : [],
  );
}

describe('the vm backend', () => {
  it('creates the unit under the vm runtime with the resolver file bound read-only', async () => {
    const { fake } = await vmStarted();
    const host = (fake.container(NAME) as Record<string, any>).HostConfig;
    expect(host.Runtime).toBe(VM);
    expect(host.Mounts).toEqual([
      { Type: 'volume', Source: `${NAME}-state`, Target: '/home/node/.personal' },
      {
        Type: 'bind',
        Source: `/var/lib/docker/volumes/${RESOLVER_VOLUME}/_data/resolv.conf`,
        Target: '/etc/resolv.conf',
        ReadOnly: true,
      },
    ]);
    expect(host.CapDrop).toEqual(['ALL']);
    expect(host.ReadonlyRootfs).toBe(true);
  });

  it('writes exactly the resolvers the guard allows before the unit is created', async () => {
    const { fake } = await vmStarted();
    expect(fake.resolverWrites).toEqual([['192.0.2.53']]);
    expect(fake.volumeFiles(RESOLVER_VOLUME)?.get('resolv.conf')).toBe('nameserver 192.0.2.53\n');
    const [writer] = fake.requests.filter((r) =>
      String(r.body?.Entrypoint?.[2]).includes('nameserver %s'),
    );
    expect(writer.body?.Entrypoint?.slice(0, 2)).toEqual(['sh', '-c']);
    expect(writer.body?.Entrypoint).not.toContain('192.0.2.53'.concat('\n'));
    const host = (writer.body as Record<string, any>).HostConfig;
    expect(host.NetworkMode).toBe('none');
    expect(host).not.toHaveProperty('Runtime');
    expect(host.Mounts).toEqual([
      { Type: 'volume', Source: RESOLVER_VOLUME, Target: '/r', ReadOnly: false },
    ]);
    const writerAt = fake.requests.findIndex((r) => r === writer);
    expect(writerAt).toBeGreaterThan(-1);
    expect(writerAt).toBeLessThan(createRequests(fake, 'unit')[0]);
  });

  it('writes the resolvers it was told, and an empty file for none', async () => {
    const told = await vmStarted({ resolvers: ['192.0.2.9', '192.0.2.8'] });
    expect(told.fake.resolverWrites).toEqual([['192.0.2.9', '192.0.2.8']]);
    const none = await vmStarted({ resolvers: [] });
    expect(none.fake.resolverWrites).toEqual([[]]);
    expect(none.fake.volumeFiles(RESOLVER_VOLUME)?.get('resolv.conf')).toBe('');
  });

  it('rewrites the file before every start, because a running guest never sees a rewrite', async () => {
    const { fake, runtime } = await vmStarted();
    await runtime.stop('alpha');
    await runtime.start(spec('alpha'), { modelApiKey: KEY });
    expect(fake.resolverWrites).toHaveLength(2);
  });

  it('keeps the resolver volume out of the units, and leaves it when a unit is destroyed', async () => {
    const { fake, runtime } = await vmStarted();
    expect(fake.volume(RESOLVER_VOLUME)).toEqual({
      'robota.personal-agent-host.install': INSTALL,
      'robota.personal-agent-host.kind': 'resolvers',
    });
    expect((await runtime.list()).map((unit) => unit.account)).toEqual(['alpha']);
    await runtime.destroy('alpha');
    expect(fake.volumeNames()).toEqual([RESOLVER_VOLUME]);
    expect(await runtime.list()).toEqual([]);
  });

  it('fails the start when the file cannot be written, and creates no unit', async () => {
    const fake = await vmEngine();
    const runtime = runtimeOn(fake, { vmRuntime: VM });
    await runtime.provision(spec('alpha'));
    fake.resolverWriteFailure = 2;
    await expect(runtime.start(spec('alpha'), {})).rejects.toThrow(/resolver file/u);
    expect(createRequests(fake, 'unit')).toEqual([]);
    expect(fake.containerNames()).toEqual([]);
  });

  it('fails the start when the engine gives no absolute path for the resolver volume', async () => {
    const fake = await vmEngine();
    const runtime = runtimeOn(fake, { vmRuntime: VM });
    await runtime.provision(spec('alpha'));
    fake.mountpointOf = (name) => (name === RESOLVER_VOLUME ? 'relative/path' : undefined);
    await expect(runtime.start(spec('alpha'), {})).rejects.toThrow(/resolver volume path/u);
    expect(createRequests(fake, 'unit')).toEqual([]);
  });

  it('refuses a resolver that is not an address before it can reach a command', async () => {
    const fake = await vmEngine();
    const runtime = runtimeOn(fake, { vmRuntime: VM, resolvers: ['1.1.1.1; reboot'] });
    await runtime.provision(spec('alpha'));
    await expect(runtime.start(spec('alpha'), {})).rejects.toThrow();
    expect(fake.resolverWrites).toEqual([]);
  });

  it('describes itself as the vm backend with its own isolation list, verified', async () => {
    const { runtime } = await vmStarted();
    const description = await runtime.describe();
    expect(description.backend).toBe('vm');
    expect(description.guard).toEqual({ state: 'verified' });
    expect(description.isolation).toContain(
      `a guest kernel of its own per unit, started by the ${VM} runtime`,
    );
    expect(description.isolation).toContain(
      'the resolvers the guard allows, from a read-only file; no disk quota',
    );
    expect(description.isolation.join('\n')).not.toMatch(/one shared kernel/u);
    expect(description.isolation.join('\n')).toMatch(/processes capped per guest by the runtime/u);
    expect(description.isolation.join('\n')).toMatch(/firewall guard/u);
  });

  it('is unverified, and refuses to start, when the runtime reports the engine host kernel', async () => {
    const fake = await vmEngine();
    fake.guestKernel = fake.kernelVersion;
    const runtime = runtimeOn(fake, { vmRuntime: VM });
    await runtime.provision(spec('alpha'));
    for (const repair of [true, false]) {
      const description = await runtime.describe({ repair });
      expect(description.guard.state).toBe('unverified');
      expect(description.guard.detail).toBe(
        `the vm runtime ${VM} did not run a guest with its own kernel: it reported the engine host's kernel`,
      );
    }
    await expect(runtime.start(spec('alpha'), {})).rejects.toMatchObject({
      code: 'guard-unverified',
    });
    expect(createRequests(fake, 'unit')).toEqual([]);
  });

  it('is unverified when the kernel helper fails', async () => {
    const fake = await vmEngine();
    fake.osreleaseFailure = 3;
    const runtime = runtimeOn(fake, { vmRuntime: VM });
    const description = await runtime.describe();
    expect(description.guard.state).toBe('unverified');
    expect(description.guard.detail).toMatch(/the helper failed with exit 3/u);
    await runtime.provision(spec('alpha'));
    await expect(runtime.start(spec('alpha'), {})).rejects.toMatchObject({
      code: 'guard-unverified',
    });
  });

  it('is unverified when the runtime is not installed on the engine', async () => {
    const fake = await newEngine();
    const runtime = runtimeOn(fake, { vmRuntime: VM });
    const description = await runtime.describe();
    expect(description.guard.state).toBe('unverified');
    expect(description.guard.detail).toMatch(new RegExp(`${VM} did not run a guest`, 'u'));
    expect(description.guard.detail).toMatch(/runtime/u);
    await runtime.provision(spec('alpha'));
    await expect(runtime.start(spec('alpha'), {})).rejects.toMatchObject({
      code: 'guard-unverified',
    });
  });

  it('keeps a successful runtime check for its lifetime', async () => {
    const { fake, runtime } = await vmStarted();
    await runtime.describe();
    await runtime.describe({ repair: false });
    await runtime.stop('alpha');
    await runtime.start(spec('alpha'), {});
    expect(fake.osreleaseReads).toBe(1);
  });

  it('asks again after a failed check', async () => {
    const fake = await vmEngine();
    const runtime = runtimeOn(fake, { vmRuntime: VM });
    fake.osreleaseFailure = 3;
    expect((await runtime.describe()).guard.state).toBe('unverified');
    fake.osreleaseFailure = undefined;
    expect((await runtime.describe()).guard.state).toBe('verified');
    expect(fake.osreleaseReads).toBe(2);
  });

  it('reports a unit that runs under another runtime as unhealthy', async () => {
    const { fake, runtime } = await vmStarted();
    expect((await runtime.inspect('alpha')).healthy).toBe(true);
    const other = runtimeOn(fake, { vmRuntime: 'other.runtime' });
    expect((await other.inspect('alpha')).healthy).toBe(false);
    expect((await other.list())[0]?.healthy).toBe(false);
  });

  it('leaves the container backend with no runtime and a single mount', async () => {
    const { fake, runtime } = await started();
    const host = (fake.container(NAME) as Record<string, any>).HostConfig;
    expect(host).not.toHaveProperty('Runtime');
    expect(host.Mounts).toHaveLength(1);
    expect((await runtime.describe()).backend).toBe('container');
    expect(fake.resolverWrites).toEqual([]);
    expect(fake.osreleaseReads).toBe(0);
  });
});

describe.each([
  ['container backend', {}],
  ['vm backend', { vmRuntime: VM }],
] as const)('maintenance on the %s', (_name, extra) => {
  const BASIC = {
    id: 'basic@1',
    contract: 'basic-v1',
    stateSchema: 'basic-v1',
    imageId: TEST_IMAGE_ID,
  } as const;

  async function running(
    options: Partial<ConstructorParameters<typeof ContainerRuntime>[0]> = {},
  ): Promise<{ fake: FakeEngine; runtime: ContainerRuntime; generation: string }> {
    const fake = await newEngine();
    if ('vmRuntime' in extra) fake.vmRuntimeName = VM;
    const runtime = runtimeOn(fake, { ...extra, ...options });
    await runtime.provision(spec('alpha'));
    await runtime.start(spec('alpha'), { modelApiKey: KEY });
    const { generation } = await runtime.inspect('alpha');
    if (generation === undefined) throw new Error('the unit has no generation');
    return { fake, runtime, generation };
  }

  const execCreates = (fake: FakeEngine) =>
    fake.requests.filter((r) => r.method === 'POST' && /\/exec$/u.test(r.path));

  it('gives a personal unit the host key and a fresh generation as environment and as a label', async () => {
    const { fake, runtime, generation } = await running();
    const body = fake.container(NAME) as Record<string, any>;
    expect(generation).toMatch(UUID);
    expect(body.Env).toEqual(
      expect.arrayContaining([
        `PERSONAL_AGENT_MAINTENANCE_KEY=${TEST_MAINTENANCE_KEY}`,
        `PERSONAL_AGENT_GENERATION=${generation}`,
      ]),
    );
    expect(body.Labels['robota.personal-agent-host.generation']).toBe(generation);
    expect((await runtime.list())[0]?.generation).toBe(generation);
    // Every creation is a new generation, so a restart can never inherit the last one.
    await runtime.stop('alpha');
    expect((await runtime.inspect('alpha')).generation).toBeUndefined();
    await runtime.start(spec('alpha'), { modelApiKey: KEY });
    expect((await runtime.inspect('alpha')).generation).toMatch(UUID);
    expect((await runtime.inspect('alpha')).generation).not.toBe(generation);
  });

  it('hands the engine only the public half of the host key', async () => {
    const { fake } = await running();
    expect(fake.recordedBodies()).toContain(TEST_MAINTENANCE_KEY);
    expect(fake.recordedBodies()).not.toMatch(/PRIVATE|pkcs8/iu);
  });

  it('gives a unit of the basic contract neither the host key nor a generation', async () => {
    const fake = await newEngine();
    if ('vmRuntime' in extra) fake.vmRuntimeName = VM;
    const runtime = runtimeOn(fake, extra);
    const basic = spec('alpha', { release: BASIC, releaseRevision: 'first' });
    await runtime.provision(basic);
    await runtime.start(basic, { agentToken: 'synthetic-agent-credential' });
    const body = fake.container(NAME) as Record<string, any>;
    expect(JSON.stringify(body.Env)).not.toMatch(/MAINTENANCE|GENERATION/u);
    expect(Object.keys(body.Labels).join()).not.toContain('generation');
    expect((await runtime.inspect('alpha')).generation).toBeUndefined();
  });

  it('gives a provider check neither: it runs no agent and takes no request', async () => {
    const { fake, runtime } = await running();
    await runtime.stop('alpha');
    await runtime.verifyProvider(
      spec('alpha', { providerRevision: 'ea6b8ca2-6ae3-4a38-a29e-fddd172989bf' }),
      { modelApiKey: KEY },
    );
    const probe = fake.requests.find((r) => r.query.name === `${NAME}_provider_probe`);
    expect(JSON.stringify(probe?.body)).not.toMatch(/MAINTENANCE|GENERATION|generation/u);
  });

  it('runs the helper as the unrelated user with the request in its environment and nowhere else', async () => {
    const { fake, runtime, generation } = await running();
    const from = fake.requests.length;
    const request = '{"signed":"request-marker-4d1f"}';
    expect(await runtime.sendMaintenance('alpha', generation, request)).toBe('ok');
    const calls = fake.requests.slice(from);
    const [exec] = execCreates(fake);
    expect(exec?.body).toEqual({
      Cmd: ['node', '-e', MAINTENANCE_HELPER],
      User: '65534',
      Env: [`PERSONAL_AGENT_MAINTENANCE_REQUEST=${request}`],
      AttachStdout: false,
      AttachStderr: false,
    });
    // Not in the arguments, the path, the query or any other call: only the exec's own environment.
    const elsewhere = calls
      .filter((r) => r !== exec)
      .map((r) => JSON.stringify([r.path, r.query, r.body]))
      .join('\n');
    expect(elsewhere).not.toContain('request-marker-4d1f');
    expect(JSON.stringify(exec?.body?.Cmd)).not.toContain('request-marker-4d1f');
    expect(
      calls.find((r) => r.path.endsWith('/start') && r.path.startsWith('/exec'))?.body,
    ).toEqual({
      Detach: true,
      Tty: false,
    });
  });

  it.each([
    [0, 'ok'],
    [2, 'busy'],
    [3, 'unsupported'],
    [4, 'conflict'],
    [5, 'denied'],
    [6, 'failed'],
    [1, 'unknown'],
    [7, 'unknown'],
    [39, 'unknown'],
    [46, 'unknown'],
    [137, 'unknown'],
    [255, 'unknown'],
  ] as const)('reads helper exit status %i as %s and nothing else', async (exitCode, outcome) => {
    const { fake, runtime, generation } = await running();
    fake.execStates = [{ Running: false, ExitCode: exitCode }];
    expect(await runtime.sendMaintenance('alpha', generation, 'request')).toBe(outcome);
  });

  it.each([
    [40, 'ingress'],
    [41, 'browser'],
    [42, 'processes'],
    [43, 'checkpoint'],
    [44, 'state'],
    [45, 'idle'],
  ] as const)('decodes exit %i as a stop failure at %s', async (exitCode, failedAt) => {
    const { fake, runtime, generation } = await running();
    fake.execStates = [{ Running: false, ExitCode: exitCode }];
    expect(await runtime.sendMaintenance('alpha', generation, 'request')).toEqual({
      status: 'failed',
      failedAt,
    });
  });

  it('waits for the helper to finish, and gives up with unknown at its bound', async () => {
    const { fake, runtime, generation } = await running();
    fake.execStates = [
      { Running: true, ExitCode: null },
      { Running: true, ExitCode: 0 },
      { Running: false, ExitCode: 2 },
    ];
    expect(await runtime.sendMaintenance('alpha', generation, 'request')).toBe('busy');

    const bounded = await running({ maintenanceMs: 300 });
    bounded.fake.execStates = Array.from({ length: 1_000 }, () => ({
      Running: true,
      ExitCode: null,
    }));
    expect(await bounded.runtime.sendMaintenance('alpha', bounded.generation, 'request')).toBe(
      'unknown',
    );
    const polls = bounded.fake.requests.filter((r) => r.path === '/exec/release-command/json');
    expect(polls).toHaveLength(6);
  });

  it('is unknown, never an error, when the engine fails the exec or the poll', async () => {
    const { fake, runtime, generation } = await running();
    fake.failNext(
      new RegExp(`POST /containers/${NAME}/exec$`, 'u'),
      409,
      'container is not running',
    );
    expect(await runtime.sendMaintenance('alpha', generation, 'request')).toBe('unknown');
    fake.failNext(/GET \/exec\/.*\/json$/u, 500, 'engine broke');
    expect(await runtime.sendMaintenance('alpha', generation, 'request')).toBe('unknown');
  });

  it('sends nothing to another generation, a stopped container or a missing unit', async () => {
    const { fake, runtime, generation } = await running();
    const other = '00000000-0000-4000-8000-000000000000';
    expect(await runtime.sendMaintenance('alpha', other, 'request')).toBe('unknown');
    expect(execCreates(fake)).toHaveLength(0);
    await runtime.stop('alpha');
    expect(await runtime.sendMaintenance('alpha', generation, 'request')).toBe('unknown');
    expect(execCreates(fake)).toHaveLength(0);
    await expect(runtime.sendMaintenance('nobody', generation, 'request')).rejects.toMatchObject({
      code: 'unknown-account',
    });
  });

  it('never repeats the request in an error', async () => {
    const { runtime, generation } = await running();
    const request = 'request-marker-91ce';
    const failure = await runtime
      .sendMaintenance('nobody', generation, request)
      .catch((error: unknown) => error);
    expect(String(failure)).not.toContain(request);
  });
});
