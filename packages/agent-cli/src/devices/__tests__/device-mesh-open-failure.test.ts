/**
 * Opening the mesh endpoint starts listening relays before the node exists: the one of the local
 * network, and the TURN relay this device runs for its others. An open that fails later closes what
 * it had started and rejects, with its own reason, only once those closes are done.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createInMemoryItemNetwork } from '@robota-sdk/agent-transport/webrtc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFileCredentialStore } from '../../credentials/file-credential-store.js';
import { createDeviceIdentityService } from '../device-identity-service.js';
import { openDeviceMesh } from '../device-mesh.js';
import { parseMeshInternetSettings } from '../mesh-internet-settings.js';
import { scriptedOperator } from './fake-secret-terminal.js';
import { createTestRuntimeContext } from './runtime-context-fixture.js';

type TFailingStep = 'records' | 'signaling' | 'local network' | 'node';

const scene = vi.hoisted(() => ({
  /** The step of the open that fails. */
  failing: 'node' as string,
  /** Whether the closes fail as well. */
  closesFail: false,
  events: [] as string[],
}));

vi.mock('@robota-sdk/agent-transport/webrtc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@robota-sdk/agent-transport/webrtc')>();
  const step = (name: string): void => {
    if (scene.failing === name) throw new Error(`${name} could not be made`);
  };
  /** Done one turn of the event loop later, as the close of a socket is. */
  const closing = async (name: string): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    scene.events.push(`${name} closed`);
    if (scene.closesFail) throw new Error(`${name} could not be closed`);
  };
  return {
    ...actual,
    createPkarrRelayStore: () => step('records'),
    createNostrRelayPool: () => step('signaling'),
    startLanMeshRelay: async (options: Parameters<typeof actual.startLanMeshRelay>[0]) => {
      step('local network');
      const relay = await actual.startLanMeshRelay(options);
      const close = relay.close.bind(relay);
      return Object.assign(relay, {
        close: async () => {
          await close();
          await closing('local relay');
        },
      });
    },
    MeshTurnRelay: {
      start: async () => ({
        endpoint: { host: '127.0.0.1', port: 3478 },
        close: () => closing('TURN relay'),
      }),
    },
    DeviceMeshNode: class {
      public constructor() {
        step('node');
      }
    },
  };
});

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agent-fixture-mesh-open-failure-'));
  scene.closesFail = false;
  scene.events = [];
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** Open an endpoint that runs both relays, with one step failing, and return why it rejected. */
async function failToOpen(failing: TFailingStep): Promise<unknown> {
  scene.failing = failing;
  const root = join(home, '.agent-fixture');
  const store = createFileCredentialStore(join(root, 'credentials'), { withinRoot: root });
  const productRuntime = createTestRuntimeContext(root);
  const service = createDeviceIdentityService({
    productRuntime,
    directory: join(root, 'devices'),
    withinRoot: root,
    store,
    openTerminal: () => scriptedOperator().session,
    defaultDeviceName: () => 'laptop',
  });
  expect((await service.init({})).ok).toBe(true);

  return openDeviceMesh({
    root,
    cryptoContext: productRuntime.cryptoContext,
    credentialServiceNamespace: productRuntime.config.credentials.serviceNamespace,
    store,
    lan: { host: '127.0.0.1', mdns: false },
    internet: {
      settings: parseMeshInternetSettings({
        dht: false,
        pkarrRelays: ['https://records.example.org'],
        nostrRelays: failing === 'signaling' ? ['wss://signals.example.org'] : [],
        relay: { serve: true },
      }),
      ...(failing === 'records' ? {} : { stores: [createInMemoryItemNetwork().store()] }),
    },
  }).then(
    () => undefined,
    (error: unknown) => {
      scene.events.push('rejected');
      return error;
    },
  );
}

const STARTED_BEFORE: readonly (readonly [TFailingStep, readonly string[]])[] = [
  ['records', ['TURN relay closed']],
  ['signaling', ['TURN relay closed']],
  ['local network', ['TURN relay closed']],
  ['node', ['local relay closed', 'TURN relay closed']],
];

describe('a failed open of the mesh endpoint', () => {
  it.each(STARTED_BEFORE)(
    'rejects once what it had started is closed, when it fails at: %s',
    async (failing, closed) => {
      const error = await failToOpen(failing);
      expect(error).toMatchObject({ message: `${failing} could not be made` });
      expect(scene.events.at(-1)).toBe('rejected');
      expect(scene.events.slice(0, -1).sort()).toEqual([...closed].sort());
    },
  );

  it.each(STARTED_BEFORE)(
    'keeps its own reason when the closes fail too, when it fails at: %s',
    async (failing, closed) => {
      scene.closesFail = true;
      const error = await failToOpen(failing);
      expect(error).toMatchObject({ message: `${failing} could not be made` });
      expect(scene.events).toHaveLength(closed.length + 1);
    },
  );
});
