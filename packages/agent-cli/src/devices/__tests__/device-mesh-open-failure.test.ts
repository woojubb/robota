/**
 * Opening the mesh endpoint with the local network on starts a listening relay before the node
 * exists; if the node cannot be made, the failed open closes that relay, and its socket with it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createInMemoryMeshRelayHub } from '@robota-sdk/agent-transport/webrtc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFileCredentialStore } from '../../credentials/file-credential-store.js';
import { createDeviceIdentityService } from '../device-identity-service.js';
import { openDeviceMesh } from '../device-mesh.js';
import { scriptedOperator } from './fake-secret-terminal.js';
import { createTestRuntimeContext } from './runtime-context-fixture.js';

let closeRelay: unknown;

vi.mock('@robota-sdk/agent-transport/webrtc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@robota-sdk/agent-transport/webrtc')>();
  return {
    ...actual,
    startLanMeshRelay: async (options: Parameters<typeof actual.startLanMeshRelay>[0]) => {
      const relay = await actual.startLanMeshRelay(options);
      closeRelay = vi.spyOn(relay, 'close');
      return relay;
    },
    DeviceMeshNode: class {
      public constructor() {
        throw new Error('node could not be made');
      }
    },
  };
});

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agent-fixture-mesh-open-failure-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe('a failed open of the mesh endpoint', () => {
  it('closes the local-network relay it had started', async () => {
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

    await expect(
      openDeviceMesh({
        root,
        cryptoContext: productRuntime.cryptoContext,
        credentialServiceNamespace: productRuntime.config.credentials.serviceNamespace,
        store,
        relay: createInMemoryMeshRelayHub().connect(),
        lan: { host: '127.0.0.1', mdns: false },
      }),
    ).rejects.toThrow(/could not be made/);
    expect(closeRelay).toHaveBeenCalledTimes(1);
  });
});
