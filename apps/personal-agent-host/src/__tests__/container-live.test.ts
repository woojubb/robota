import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { parseSubnetPool } from '../config.js';
import { ContainerRuntime } from '../runtime/container/backend.js';
import { EngineClient } from '../runtime/container/engine-client.js';
import { guardTableName } from '../runtime/container/guard-rules.js';
import { runHelper } from '../runtime/container/helper.js';
import { LABEL_ACCOUNT, LABEL_INSTALL } from '../runtime/container/names.js';
import { parseHostRoutes } from '../runtime/container/routes.js';
import type { IRuntimePort, IUnitSpec } from '../runtime/port.js';
import {
  describeRuntimePortContract,
  TEST_MAINTENANCE_KEY,
  unitSpecFor,
} from '../runtime/testing/contract.js';

/**
 * The contract suite against a real engine. Opt in with PERSONAL_AGENT_HOST_LIVE_ENGINE=1 and name
 * the images: PERSONAL_AGENT_HOST_LIVE_IMAGE (the agent image, built from docker/personal-agent) and
 * PERSONAL_AGENT_HOST_LIVE_GUARD_IMAGE (an image with the nft tool). It creates and removes real
 * containers, networks, volumes and one firewall table, all under a random install id. Run it once;
 * it is not part of CI. Set PERSONAL_AGENT_HOST_LIVE_VM_RUNTIME to an installed hardware-virtualized
 * runtime (for example io.containerd.kata.v2) to run the same suite as the vm backend.
 */
const LIVE = process.env.PERSONAL_AGENT_HOST_LIVE_ENGINE === '1';
const IMAGE = process.env.PERSONAL_AGENT_HOST_LIVE_IMAGE ?? 'personal-agent:local';
const GUARD_IMAGE =
  process.env.PERSONAL_AGENT_HOST_LIVE_GUARD_IMAGE ?? 'personal-agent-host-guard:local';
const ENDPOINT = process.env.PERSONAL_AGENT_HOST_LIVE_ENDPOINT ?? 'unix:///var/run/docker.sock';
const POOL = process.env.PERSONAL_AGENT_HOST_LIVE_POOL ?? '10.213.0.0/24';
const VM_RUNTIME = process.env.PERSONAL_AGENT_HOST_LIVE_VM_RUNTIME || undefined;

const installId = randomBytes(4).toString('hex');
const pool = parseSubnetPool(POOL);
const SLOTS: Record<string, number> = { alpha: 0, beta: 1, nobody: 2 };

/** The id the agent image resolves to; set before the suite runs. */
let liveImageId = '';

function spec(account: string): IUnitSpec {
  return unitSpecFor(account, {
    installId,
    image: liveImageId,
    subnetSlot: SLOTS[account] ?? 3,
    provider: { type: 'openai', model: 'live-contract-model', baseUrl: 'http://203.0.113.9/v1' },
  });
}

function runtime(): ContainerRuntime {
  if (typeof pool === 'string') throw new Error(pool);
  return new ContainerRuntime({
    engine: new EngineClient({ endpoint: ENDPOINT }),
    installId,
    subnetPool: pool,
    guardImage: GUARD_IMAGE,
    maintenanceKey: TEST_MAINTENANCE_KEY,
    readyTimeoutMs: 120_000,
    ...(VM_RUNTIME ? { vmRuntime: VM_RUNTIME } : {}),
  });
}

/** Every unit gets a key, because the agent refuses to configure a provider without one. */
function withKey(port: IRuntimePort): IRuntimePort {
  return new Proxy(port, {
    get(target, property, receiver) {
      if (property === 'start') {
        return (unit: IUnitSpec, secrets: { modelApiKey?: string }) =>
          target.start(unit, { modelApiKey: 'live-contract-key-0123456789', ...secrets });
      }
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
}

if (LIVE) {
  beforeAll(async () => {
    liveImageId = await runtime().resolveImage(IMAGE);
  });
  // Starting a unit waits until it is healthy, and that wait alone is given two minutes above.
  vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });
  describeRuntimePortContract('container backend on the local engine', () => withKey(runtime()), {
    specFor: spec,
    makeUnverified: () => {
      if (typeof pool === 'string') throw new Error(pool);
      // The agent image has no firewall tool, so as the guard image it stands in for a host without
      // the firewall; it is on the engine already, and it can still read the host's routes.
      return new ContainerRuntime({
        engine: new EngineClient({ endpoint: ENDPOINT }),
        installId,
        subnetPool: pool,
        guardImage: IMAGE,
        maintenanceKey: TEST_MAINTENANCE_KEY,
        readyTimeoutMs: 120_000,
        ...(VM_RUNTIME ? { vmRuntime: VM_RUNTIME } : {}),
      });
    },
  });

  describe.runIf(VM_RUNTIME !== undefined)('the vm runtime on the local engine', () => {
    it('starts the unit under the configured runtime and reports a verified guard', async () => {
      const port = withKey(runtime());
      await port.provision(spec('alpha'));
      try {
        await port.start(spec('alpha'), {});
        const engine = new EngineClient({ endpoint: ENDPOINT });
        const container = await engine.json<{ HostConfig?: { Runtime?: string } }>(
          'GET',
          `/containers/pah-${installId}-alpha/json`,
        );
        expect(container.HostConfig?.Runtime).toBe(VM_RUNTIME);
        expect((await port.describe()).guard.state).toBe('verified');
      } finally {
        await port.destroy('alpha');
      }
    });
  });

  describe('a pool that overlaps a real route of the engine host', () => {
    it('refuses to provision and leaves nothing', async () => {
      const engine = new EngineClient({ endpoint: ENDPOINT });
      const probe = await runHelper(
        engine,
        installId,
        { image: GUARD_IMAGE, entrypoint: ['cat', '/proc/net/route'], network: 'host' },
        120_000,
      );
      // The engine host's own subnet, not one of the engine's bridges, when there is one.
      const candidates = parseHostRoutes(probe.output).filter(
        (r) =>
          typeof parseSubnetPool(`${r.cidr.split('/')[0].replace(/\.\d+$/u, '.0')}/24`) !==
          'string',
      );
      const route = candidates.find((r) => !/^(docker|br-)/u.test(r.iface)) ?? candidates[0];
      if (!route) throw new Error('the engine host has no private route to overlap');
      const covering = parseSubnetPool(`${route.cidr.split('/')[0].replace(/\.\d+$/u, '.0')}/24`);
      if (typeof covering === 'string') throw new Error(covering);
      const first = route.cidr.split('/')[0].split('.').map(Number);
      const slot = Math.floor((first[3] ?? 0) / 8);
      const overlapping = new ContainerRuntime({
        engine,
        installId,
        subnetPool: covering,
        guardImage: GUARD_IMAGE,
        maintenanceKey: TEST_MAINTENANCE_KEY,
      });
      process.stdout.write(
        `host route ${route.cidr} on ${route.iface}; pool ${covering.cidr}; slot ${slot}\n`,
      );
      const error = (await overlapping
        .provision({ ...spec('overlap'), subnetSlot: slot })
        .catch((e: unknown) => e)) as Error;
      process.stdout.write(`${error.message}\n`);
      expect(error.message).toMatch(/overlaps a route of the engine host/u);
      expect(await overlapping.list()).toEqual([]);
      // Only this account's objects: install-wide ones (the vm backend's resolver file) may exist.
      const filters = JSON.stringify({
        label: [`${LABEL_INSTALL}=${installId}`, `${LABEL_ACCOUNT}=overlap`],
      });
      const volumes = await engine.json<{ Volumes?: unknown[] | null }>('GET', '/volumes', {
        query: { filters },
      });
      const networks = await engine.json<unknown[] | null>('GET', '/networks', {
        query: { filters },
      });
      expect([(volumes.Volumes ?? []).length, (networks ?? []).length]).toEqual([0, 0]);
    });
  });

  afterAll(async () => {
    // Leave the engine as found: nothing labelled with this install, and no table of its.
    const engine = new EngineClient({ endpoint: ENDPOINT });
    const filters = JSON.stringify({ label: [`${LABEL_INSTALL}=${installId}`] });
    const containers = await engine.json<Array<{ Id: string }> | null>('GET', '/containers/json', {
      query: { all: '1', filters },
    });
    for (const c of containers ?? [])
      await engine.text('DELETE', `/containers/${c.Id}`, { query: { force: '1' } });
    const networks = await engine.json<Array<{ Id: string }> | null>('GET', '/networks', {
      query: { filters },
    });
    for (const n of networks ?? []) await engine.text('DELETE', `/networks/${n.Id}`);
    const volumes = await engine.json<{ Volumes?: Array<{ Name: string }> | null }>(
      'GET',
      '/volumes',
      { query: { filters } },
    );
    for (const v of volumes.Volumes ?? []) await engine.text('DELETE', `/volumes/${v.Name}`);
    await runHelper(
      engine,
      installId,
      {
        image: GUARD_IMAGE,
        entrypoint: [
          'sh',
          '-c',
          `nft delete table inet ${guardTableName(installId)} 2>/dev/null; true`,
        ],
        network: 'host',
        capAdd: ['NET_ADMIN'],
      },
      120_000,
    ).catch(() => undefined);
  });
} else {
  describe.skip('container backend on the local engine (set PERSONAL_AGENT_HOST_LIVE_ENGINE=1)', () =>
    undefined);
}
