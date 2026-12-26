/**
 * Turning the device mesh on at interactive startup: only the explicit user setting opens it, only
 * for a device with an identity, with the default policy and the terminal operator's approver, and
 * exit closes it.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createFileCredentialStore } from '../../credentials/file-credential-store.js';
import { createDeviceIdentityService } from '../device-identity-service.js';
import { createDeviceMeshHost } from '../device-mesh-host.js';
import { overrideProductSecureMode } from '../../product/session-sealing.js';
import { SECURE_SURFACES } from '@robota-sdk/agent-local-host';
import { parseMeshSettings } from '../mesh-settings.js';
import { scriptedOperator } from './fake-secret-terminal.js';
import { createTestRuntimeContext } from './runtime-context-fixture.js';
import type { ICliRuntimeContext } from '../../product/runtime-context.js';

import type { IDeviceMeshEndpoint, IOpenDeviceMeshOptions } from '../device-mesh.js';
import type { IOperatorApprover } from '@robota-sdk/agent-interface/session-mobility';
import {
  MeshLinkEndedError,
  MeshRelayNeededError,
  type IDeviceMeshLink,
  type IDeviceMeshRefusal,
} from '@robota-sdk/agent-transport/webrtc';

let home: string;
let root: string;
let productRuntime: ICliRuntimeContext;
const store = () => createFileCredentialStore(join(root, 'credentials'), { withinRoot: root });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agent-fixture-mesh-host-'));
  root = join(home, '.agent-fixture');
  productRuntime = createTestRuntimeContext(root);
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});

async function withIdentity(): Promise<void> {
  const service = createDeviceIdentityService({
    productRuntime,
    directory: join(root, 'devices'),
    withinRoot: root,
    store: store(),
    openTerminal: () => scriptedOperator().session,
    defaultDeviceName: () => 'laptop',
  });
  expect((await service.init({})).ok).toBe(true);
}

function fakeOpen() {
  const close = vi.fn();
  const refresh = vi.fn(async () => undefined);
  const refusals: ((refusal: IDeviceMeshRefusal) => void)[] = [];
  const links: ((link: IDeviceMeshLink) => void)[] = [];
  const endpoint = {
    node: {
      onLink: (handler: (link: IDeviceMeshLink) => void) => {
        links.push(handler);
        return () => undefined;
      },
      onRefusal: (handler: (refusal: IDeviceMeshRefusal) => void) => {
        refusals.push(handler);
        return () => undefined;
      },
      stop: () => undefined,
    },
    refresh,
    close,
  } as unknown as IDeviceMeshEndpoint;
  const open = vi.fn(async (_options: IOpenDeviceMeshOptions) => endpoint);
  const refuse = (refusal: IDeviceMeshRefusal): void => {
    for (const handler of refusals) handler(refusal);
  };
  const link = (deviceId: string) => {
    const closed = new Set<() => void>();
    let closeCause: MeshLinkEndedError | undefined;
    const linked = {
      admission: { deviceId, locality: 'local' },
      onMessage: () => () => undefined,
      onFileChannel: () => () => undefined,
      onClose: (handler: () => void) => {
        closed.add(handler);
        return () => closed.delete(handler);
      },
      get closeCause() {
        return closeCause;
      },
    } as unknown as IDeviceMeshLink;
    for (const handler of links) handler(linked);
    return (end: MeshLinkEndedError['end'], cause?: unknown) => {
      closeCause = new MeshLinkEndedError({ end, cause, stage: 'admitted', role: 'answerer' });
      for (const handler of closed) handler();
    };
  };
  return { open, close, refuse, refresh, link };
}

/** An attempt that ended before admission, refused with the transport's own account of it. */
function ended(
  deviceId: string,
  details: Pick<ConstructorParameters<typeof MeshLinkEndedError>[0], 'end' | 'stage'> & {
    readonly detail?: string;
    readonly cause?: unknown;
  },
): IDeviceMeshRefusal {
  return {
    deviceId,
    end: details.end,
    error: new MeshLinkEndedError({ role: 'offerer', ...details }),
  };
}

const APPROVER: IOperatorApprover = { approve: async () => false };
const NO_INTERNET = { dht: false, pkarrRelays: [], nostrRelays: [] };

function host(transports: unknown, open: ReturnType<typeof fakeOpen>['open'], said: string[] = []) {
  return createDeviceMeshHost({
    productRuntime,
    root,
    store: store(),
    readTransports: () => transports,
    open,
    lan: false,
    relay: () => undefined,
    report: (message) => said.push(message),
  });
}

describe('the mesh setting', () => {
  it('is off unless set, and takes presence, message, file and handoff by default', () => {
    expect(parseMeshSettings(undefined).enabled).toBe(false);
    expect(parseMeshSettings({ mesh: { options: NO_INTERNET } }).enabled).toBe(false);
    const on = parseMeshSettings({ mesh: { enabled: true } });
    expect(on.enabled).toBe(true);
    expect(on.policy).toEqual(['file', 'handoff', 'message', 'presence']);
  });

  it('keeps delegate, observe and drive off unless configured', () => {
    const policy = parseMeshSettings({ mesh: { enabled: true } }).policy;
    for (const capability of ['delegate', 'observe', 'drive']) {
      expect(policy).not.toContain(capability);
    }
    expect(
      parseMeshSettings({
        mesh: { enabled: true, options: { capabilities: ['message', 'drive'] } },
      }).policy,
    ).toEqual(['drive', 'message']);
  });

  it('refuses a malformed value, naming the setting', () => {
    expect(() => parseMeshSettings({ mesh: { enabled: 'yes' } })).toThrow(
      /transports\.mesh\.enabled/,
    );
    expect(() =>
      parseMeshSettings({ mesh: { enabled: true, options: { capabilities: ['everything'] } } }),
    ).toThrow(/capabilities/);
  });
});

describe('where the setting is read', () => {
  const realHome = process.env.HOME;

  afterEach(() => {
    process.env.HOME = realHome;
    vi.restoreAllMocks();
  });

  function writeJson(path: string, value: unknown): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  }

  function hostUnderHome(open: ReturnType<typeof fakeOpen>['open']) {
    process.env.HOME = home;
    return createDeviceMeshHost({
      productRuntime,
      store: store(),
      open,
      lan: false,
      relay: () => undefined,
      report: () => undefined,
    });
  }

  it('opens from the user settings under HOME', async () => {
    await withIdentity();
    writeJson(join(root, 'settings.json'), {
      transports: { mesh: { enabled: true, options: NO_INTERNET } },
    });
    const { open } = fakeOpen();
    await hostUnderHome(open).start({ operatorApprover: APPROVER });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('never opens because a project turns it on', async () => {
    await withIdentity();
    const project = join(home, 'project');
    const on = { transports: { mesh: { enabled: true, options: NO_INTERNET } } };
    for (const file of [
      join('.agent-fixture', 'settings.json'),
      join('.agent-fixture', 'settings.local.json'),
      join('.claude', 'settings.json'),
      join('.claude', 'settings.local.json'),
    ]) {
      writeJson(join(project, file), on);
    }
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    const { open } = fakeOpen();
    const mesh = hostUnderHome(open);
    await mesh.start({ operatorApprover: APPROVER });
    expect(open).not.toHaveBeenCalled();
    expect(mesh.status().state).toBe('off');
  });
});

describe('opening the mesh at startup', () => {
  it('opens nothing when the setting is off', async () => {
    await withIdentity();
    const { open } = fakeOpen();
    const mesh = host({ mesh: { options: NO_INTERNET } }, open);
    await mesh.start({ operatorApprover: APPROVER });
    expect(open).not.toHaveBeenCalled();
    expect(mesh.status().state).toBe('off');
  });

  it('opens nothing for a device with no identity, and points to /devices join as well as init', async () => {
    const { open } = fakeOpen();
    const said: string[] = [];
    const mesh = host({ mesh: { enabled: true, options: NO_INTERNET } }, open, said);
    await mesh.start({ operatorApprover: APPROVER });
    expect(open).not.toHaveBeenCalled();
    expect(mesh.status().state).toBe('off');
    const text = said.join('\n');
    expect(text).toContain('/devices join');
    expect(text).toContain('/devices add');
    expect(text).toContain('/devices init');
    // `init` on a device of a user who has others makes an identity that can never link to them.
    expect(text).toMatch(/separate identity/);
    expect(text).toMatch(/never link/);
  });

  it('opens once an identity is created mid-session, with the approver it was started with', async () => {
    const { open } = fakeOpen();
    const said: string[] = [];
    const mesh = host({ mesh: { enabled: true, options: NO_INTERNET } }, open, said);
    await mesh.start({ operatorApprover: APPROVER });
    expect(open).not.toHaveBeenCalled();

    await withIdentity();
    await mesh.identityChanged();

    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]![0].operatorApprover).toBe(APPROVER);
    expect(mesh.status().state).toBe('on');
    expect(mesh.ownDeviceId()).toBeDefined();
  });

  it('opens nothing on an identity change when the setting is off, or before startup asked', async () => {
    await withIdentity();
    const off = fakeOpen();
    const disabled = host({ mesh: { options: NO_INTERNET } }, off.open);
    await disabled.start({ operatorApprover: APPROVER });
    await disabled.identityChanged();
    expect(off.open).not.toHaveBeenCalled();

    const early = fakeOpen();
    const notStarted = host({ mesh: { enabled: true, options: NO_INTERNET } }, early.open);
    await notStarted.identityChanged();
    expect(early.open).not.toHaveBeenCalled();
  });

  it('puts changed lists in force on the open mesh, which pushes them to the linked devices', async () => {
    await withIdentity();
    const { open, refresh } = fakeOpen();
    const mesh = host({ mesh: { enabled: true, options: NO_INTERNET } }, open);
    await mesh.start({ operatorApprover: APPROVER });
    await mesh.identityChanged();
    expect(open).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('opens it with the default policy and the terminal approver when the setting is on', async () => {
    await withIdentity();
    const { open } = fakeOpen();
    const mesh = host({ mesh: { enabled: true, options: NO_INTERNET } }, open);
    await mesh.start({ operatorApprover: APPROVER });
    expect(open).toHaveBeenCalledTimes(1);
    const options = open.mock.calls[0]![0];
    expect(options.localPolicy).toEqual(['file', 'handoff', 'message', 'presence']);
    expect(options.operatorApprover).toBe(APPROVER);
    expect(options.root).toBe(root);
    expect(mesh.status()).toMatchObject({ state: 'on', linked: [] });
  });

  it('is opened by one session of a device at a time', async () => {
    await withIdentity();
    const settings = { mesh: { enabled: true, options: NO_INTERNET } };
    const first = fakeOpen();
    const second = fakeOpen();
    const said: string[] = [];
    const holder = host(settings, first.open);
    const other = host(settings, second.open, said);
    await holder.start({ operatorApprover: APPROVER });
    await other.start({ operatorApprover: APPROVER });
    expect(first.open).toHaveBeenCalledTimes(1);
    expect(second.open).not.toHaveBeenCalled();
    expect(other.status()).toMatchObject({ state: 'failed' });
    expect(other.status().reason).toMatch(/another session on this device has the mesh open/);
    expect(said.join('\n')).toMatch(/another session on this device has the mesh open/);

    // Once the holder exits, the lock is gone before `close` returns — a process exiting right after
    // leaves none behind — and the next session opens it.
    const lock = join(root, 'devices', 'mesh.lock');
    expect(existsSync(lock)).toBe(true);
    holder.close();
    expect(existsSync(lock)).toBe(false);
    const third = fakeOpen();
    await host(settings, third.open).start({ operatorApprover: APPROVER });
    expect(third.open).toHaveBeenCalledTimes(1);
  });

  it('closes its mesh, and says why, once another session took the mesh over after a stall', async () => {
    await withIdentity();
    const { open, close } = fakeOpen();
    const said: string[] = [];
    const mesh = host({ mesh: { enabled: true, options: NO_INTERNET } }, open, said);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await mesh.start({ operatorApprover: APPROVER });
    expect(mesh.status().state).toBe('on');

    // Another session found this one's lock stale (this machine slept) and took it over.
    const lock = join(root, 'devices', 'mesh.lock');
    writeFileSync(lock, 'another-session');

    // It learns of it when it next refreshes its lock.
    vi.advanceTimersToNextTimer();
    expect(close).toHaveBeenCalledTimes(1);
    expect(mesh.status().state).toBe('failed');
    expect(mesh.status().reason).toMatch(/another session on this device took it over/);
    expect(mesh.ownDeviceId()).toBeUndefined();
    expect(said.join('\n')).toMatch(/took it over/);
    // The session that took it over keeps its lock, and this one does not reopen on its own.
    mesh.close();
    expect(readFileSync(lock, 'utf8')).toBe('another-session');
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('passes the relay settings to the mesh it opens', async () => {
    await withIdentity();
    const { open } = fakeOpen();
    const relay = { serve: true, port: 3479, relayPorts: { min: 49160, max: 49170 } };
    const turnServers = [{ urls: 'turn:turn.example.org:3478', username: 'u', credential: 'c' }];
    // The DHT carries the relay's address to the other devices; no Nostr relays.
    const options = { nostrRelays: [], relay, turnServers, relayOnly: true };
    const mesh = host({ mesh: { enabled: true, options } }, open);
    await mesh.start({ operatorApprover: APPROVER });

    expect(open).toHaveBeenCalledTimes(1);
    const settings = open.mock.calls[0]![0].internet?.settings;
    expect(settings?.relay).toMatchObject({ serve: true, port: 3479, allowPrivatePeers: true });
    expect(settings?.turnServers).toEqual(turnServers);
    expect(settings?.relayOnly).toBe(true);
    expect(mesh.status().sources).toEqual([
      'the Mainline DHT',
      'relays only: the relays your devices run, then 1 TURN server of yours',
      'your relay for your other devices, on port 3479',
    ]);
  });

  it('uses TURN servers of the user even with public discovery off', async () => {
    await withIdentity();
    const { open } = fakeOpen();
    const turnServers = [{ urls: 'turn:turn.example.org:3478', username: 'u', credential: 'c' }];
    const mesh = host({ mesh: { enabled: true, options: { ...NO_INTERNET, turnServers } } }, open);
    await mesh.start({ operatorApprover: APPROVER });
    expect(open.mock.calls[0]![0].internet?.settings.turnServers).toEqual(turnServers);
    expect(mesh.status().sources).toEqual(['1 TURN server of yours when no direct path works']);
  });

  it('refuses to run a relay no device could learn of', async () => {
    await withIdentity();
    const { open } = fakeOpen();
    const said: string[] = [];
    const options = { ...NO_INTERNET, relay: { serve: true } };
    const mesh = host({ mesh: { enabled: true, options } }, open, said);
    await mesh.start({ operatorApprover: APPROVER });
    expect(open).not.toHaveBeenCalled();
    expect(mesh.status()).toMatchObject({ state: 'failed' });
    expect(said.join('\n')).toMatch(/relay\.serve/);
  });

  describe('a device link that ends before or after admission', () => {
    async function opened() {
      await withIdentity();
      const { open, refuse, link } = fakeOpen();
      const said: string[] = [];
      const mesh = host({ mesh: { enabled: true, options: NO_INTERNET } }, open, said);
      onTestFinished(() => mesh.close());
      await mesh.start({ operatorApprover: APPROVER });
      return { mesh, refuse, link, said };
    }

    it('names the linked device that stopped reading, once, and removes it', async () => {
      const { mesh, link, said } = await opened();
      const id = mesh.ownDeviceId()!;
      const end = link(id);
      expect(mesh.isLinked(id)).toBe(true);
      end('stalled', new Error('pending byte limit reached'));
      expect(mesh.isLinked(id)).toBe(false);
      expect(said).toEqual(['laptop is no longer linked: it stopped reading what was sent to it']);
    });

    it('reports a write error but stays quiet about an orderly close', async () => {
      const { mesh, link, said } = await opened();
      link('a')('closed', new Error('write failed'));
      link('b')('closed');
      expect(mesh.devices()).toEqual([]);
      expect(said).toEqual(['device a is no longer linked: write failed']);
    });

    it('ignores the previous link ending after a replacement', async () => {
      const { mesh, link, said } = await opened();
      const endPrevious = link('a');
      link('a');
      endPrevious('stalled');
      expect(mesh.isLinked('a')).toBe(true);
      expect(said).toEqual([]);
    });

    it('is said to need a relay once, with the settings that give it one', async () => {
      const { refuse, said } = await opened();
      const needed = new MeshRelayNeededError('device-b', 'relay-only');
      refuse({ deviceId: 'device-b', end: 'signaling', error: needed });
      refuse({ deviceId: 'device-b', end: 'signaling', error: needed });
      expect(said).toEqual([
        `device device-b could not be linked: ${needed.message} ` +
          'See `transports.mesh.options.relay` and `turnServers`.',
      ]);
    });

    it('is said with what caused the end, and without the relay settings', async () => {
      const { refuse, said } = await opened();
      const cause = new Error('the handshake was refused');
      refuse(ended('device-b', { end: 'handshake', stage: 'handshake', cause }));
      expect(said).toEqual(['device device-b could not be linked: the handshake was refused']);
    });

    it("is said with the link's own account when nothing else caused the end", async () => {
      const { refuse, said } = await opened();
      refuse(
        ended('device-b', { end: 'closed', stage: 'connecting', detail: 'connection failed' }),
      );
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(
        /^device device-b could not be linked: .*connecting.*connection failed/,
      );
    });

    it('is said with the reason of a refusal that no link gave', async () => {
      const { refuse, said } = await opened();
      const error = new Error('peer device was revoked');
      refuse({ deviceId: 'device-b', end: 'closed', error });
      refuse({ deviceId: 'device-c', end: 'closed' });
      expect(said).toEqual([
        'device device-b could not be linked: peer device was revoked',
        'device device-c could not be linked: closed',
      ]);
    });

    it('is called by its name in the device list', async () => {
      const { mesh, refuse, said } = await opened();
      refuse({ deviceId: mesh.ownDeviceId()!, end: 'closed' });
      expect(said).toEqual(['laptop could not be linked: closed']);
    });

    it('is said once for each kind of refusal, whatever the text and the order they come in', async () => {
      const { refuse, said } = await opened();
      const timeout = (detail: string) =>
        ended('device-b', { end: 'timeout', stage: 'connecting', detail });
      refuse(timeout('3 candidates'));
      refuse(timeout('4 candidates'));
      expect(said).toHaveLength(1);
      refuse(ended('device-b', { end: 'timeout', stage: 'handshake' }));
      refuse(ended('device-b', { end: 'closed', stage: 'handshake' }));
      expect(said).toHaveLength(3);
      refuse(timeout('5 candidates'));
      expect(said).toHaveLength(3);
      // Another device is told apart.
      refuse(ended('device-c', { end: 'timeout', stage: 'connecting' }));
      expect(said).toHaveLength(4);
    });

    it('is said again once it had linked in between', async () => {
      const { mesh, refuse, link, said } = await opened();
      const refusal = ended('device-b', { end: 'timeout', stage: 'connecting' });
      refuse(refusal);
      link('device-b');
      expect(mesh.isLinked('device-b')).toBe(true);
      refuse(refusal);
      expect(said).toHaveLength(2);
    });
  });

  it('refuses a malformed relay setting at startup, naming it', async () => {
    await withIdentity();
    const { open } = fakeOpen();
    const said: string[] = [];
    const mesh = host(
      { mesh: { enabled: true, options: { ...NO_INTERNET, relay: { host: '::' } } } },
      open,
      said,
    );
    await mesh.start({ operatorApprover: APPROVER });
    expect(open).not.toHaveBeenCalled();
    expect(mesh.status()).toMatchObject({ state: 'failed' });
    expect(said.join('\n')).toMatch(/relay\.host/);
  });

  it('names how it finds devices', async () => {
    await withIdentity();
    const { open } = fakeOpen();
    const mesh = createDeviceMeshHost({
      productRuntime,
      root,
      store: store(),
      readTransports: () => ({ mesh: { enabled: true, options: { pkarrRelays: [] } } }),
      open,
      relay: () => undefined,
      report: () => undefined,
    });
    await mesh.start({ operatorApprover: APPROVER });
    expect(mesh.status().sources).toEqual([
      'the local network (mDNS, remembered addresses)',
      'the Mainline DHT',
      `${parseMeshSettings({ mesh: {} }).internet.nostrRelays.length} Nostr relays`,
    ]);
  });

  it('says it could not start when opening fails, and the session goes on', async () => {
    await withIdentity();
    const open = vi.fn(async () => {
      throw new Error('address in use');
    });
    const said: string[] = [];
    const mesh = host({ mesh: { enabled: true, options: NO_INTERNET } }, open, said);
    await mesh.start({ operatorApprover: APPROVER });
    expect(mesh.status()).toMatchObject({ state: 'failed', reason: 'address in use' });
    expect(said.join('\n')).toContain('address in use');
  });

  it('in secure mode opens nothing and says why, and the session goes on', async () => {
    await withIdentity();
    const { open } = fakeOpen();
    const said: string[] = [];
    const mesh = host({ mesh: { enabled: true, options: NO_INTERNET } }, open, said);
    const { secure } = SECURE_SURFACES['device-mesh'];
    overrideProductSecureMode(productRuntime, true);
    try {
      await mesh.start({ operatorApprover: APPROVER });
    } finally {
      overrideProductSecureMode(productRuntime, false);
    }
    expect(open).not.toHaveBeenCalled();
    expect(mesh.status()).toMatchObject({ state: 'failed' });
    expect(said.join('\n')).toContain(secure.admit === 'none' ? secure.reason : 'a reason');
  });

  it('closes the mesh on exit', async () => {
    await withIdentity();
    const { open, close } = fakeOpen();
    const mesh = host({ mesh: { enabled: true, options: NO_INTERNET } }, open);
    await mesh.start({ operatorApprover: APPROVER });
    mesh.close();
    expect(close).toHaveBeenCalledTimes(1);
    expect(mesh.status().state).toBe('off');
  });

  it('closes a mesh that finishes opening after exit', async () => {
    await withIdentity();
    const { close } = fakeOpen();
    // Exit comes while the mesh opens.
    const open = vi.fn(async () => {
      mesh.close();
      return { node: { onLink: () => () => undefined }, close } as unknown as IDeviceMeshEndpoint;
    });
    const mesh = host({ mesh: { enabled: true, options: NO_INTERNET } }, open);
    await mesh.start({ operatorApprover: APPROVER });
    expect(close).toHaveBeenCalledTimes(1);
    expect(mesh.status().state).toBe('off');
  });
});
