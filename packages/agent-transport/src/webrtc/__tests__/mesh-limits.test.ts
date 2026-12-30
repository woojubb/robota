/**
 * The limits a caller sets on the device mesh and on an enrollment: one no timer can hold is refused
 * where it is given, under its name, with nothing started for it.
 */
import { describe, expect, it, vi } from 'vitest';

import { UNHELD_LIMITS, refusalOf } from '../../__tests__/unheld-limits.js';
import { DeviceMeshNode, type IDeviceMeshNodeOptions } from '../device-mesh-node.js';
import { DiscoveringMeshRelay, startLanMeshRelay } from '../discovering-mesh-relay.js';
import { dialEnrollment, listenForEnrollment } from '../enrollment-link.js';
import { MeshDht } from '../mesh-dht.js';
import { createInMemoryMeshAddressCache } from '../mesh-discovery.js';
import { MeshMdns } from '../mesh-mdns.js';

const LONGEST = 2 ** 31 - 1;

/** `[option, limit]` for every limit no timer can hold; a delay may be zero. */
const limits = <T extends string>(...options: readonly T[]) =>
  options.flatMap((option) => UNHELD_LIMITS.map((ms) => [option, ms] as const));
const delays = <T extends string>(option: T) => limits(option).filter(([, ms]) => ms !== 0);

function watchedRelay() {
  return {
    declarePresence: vi.fn(),
    send: vi.fn(),
    onMessage: vi.fn(() => () => undefined),
    onAbsent: vi.fn(() => () => undefined),
    close: vi.fn(),
  };
}

function untouched(relay: ReturnType<typeof watchedRelay>): void {
  for (const call of Object.values(relay)) expect(call).not.toHaveBeenCalled();
}

describe('a device mesh node', () => {
  const node = (over: Partial<IDeviceMeshNodeOptions>): DeviceMeshNode =>
    new DeviceMeshNode({ relay: watchedRelay(), ...over } as unknown as IDeviceMeshNodeOptions);

  it.each(limits('connectTimeoutMs', 'handshakeTimeoutMs'))(
    'refuses %s %d when it is made',
    (option, ms) => {
      expect(() => node({ [option]: ms })).toThrow(refusalOf(option, ms));
    },
  );

  it.each(UNHELD_LIMITS)(
    'refuses to connect within %d ms, before it looks for the peer',
    async (ms) => {
      await expect(node({}).connect('a-device', ms)).rejects.toThrow(refusalOf('timeoutMs', ms));
    },
  );
});

describe('an enrollment', () => {
  const at = { inbound: 'here', outbound: 'there' };

  it.each(UNHELD_LIMITS)('refuses to dial within %d ms, before it signals', async (ms) => {
    const relay = watchedRelay();
    await expect(dialEnrollment({ ...at, relay, connectTimeoutMs: ms })).rejects.toThrow(
      refusalOf('connectTimeoutMs', ms),
    );
    untouched(relay);
  });

  it.each(UNHELD_LIMITS)('refuses to listen with %d ms per attempt, before one arrives', (ms) => {
    const relay = watchedRelay();
    const listen = () =>
      listenForEnrollment({ ...at, relay, connectTimeoutMs: ms, onChannel: () => undefined });
    expect(listen).toThrow(refusalOf('connectTimeoutMs', ms));
    untouched(relay);
  });
});

describe('the discovering relay', () => {
  const make = (over: object) => {
    const relay = watchedRelay();
    const listener = { port: 1, setPresence: vi.fn(), onMessage: vi.fn(), close: vi.fn() };
    return {
      relay,
      build: () => new DiscoveringMeshRelay({ relay, listener, sources: [], ...over }),
    };
  };

  it.each(limits('probeTimeoutMs', 'sourceTimeoutMs', 'admissionTimeoutMs'))(
    'refuses %s %d when it is made',
    (option, ms) => {
      const { relay, build } = make({ [option]: ms });
      expect(build).toThrow(refusalOf(option, ms));
      untouched(relay);
    },
  );

  it.each(UNHELD_LIMITS)('refuses a source that would look for %d ms, and says which', (ms) => {
    const candidates = () => Promise.resolve([]);
    const { relay, build } = make({ sources: [{ candidates }, { candidates, timeoutMs: ms }] });
    expect(build).toThrow(refusalOf('sources[1].timeoutMs', ms));
    untouched(relay);
  });

  it('refuses a limit of its mDNS source before this device listens', async () => {
    const cache = createInMemoryMeshAddressCache();
    await expect(
      startLanMeshRelay({ cache, host: '127.0.0.1', mdns: { lookupTimeoutMs: 0 } }),
    ).rejects.toThrow(refusalOf('lookupTimeoutMs', 0));
    // The port of an endpoint that was bound is remembered at once.
    expect(cache.lastListenPort()).toBeUndefined();
  });
});

describe('the candidate sources', () => {
  const dht = (over: object) => () => new MeshDht({ stores: [], addresses: () => [], ...over });
  const mdns = (over: object) => () => new MeshMdns(over);

  it.each([...limits('lookupTimeoutMs'), ...delays('maxPublishJitterMs')])(
    'public records refuse %s %d',
    (option, ms) => {
      expect(dht({ [option]: ms })).toThrow(refusalOf(option, ms));
    },
  );

  it.each([...limits('lookupTimeoutMs', 'answerGraceMs'), ...delays('minAnswerIntervalMs')])(
    'mDNS refuses %s %d',
    (option, ms) => {
      expect(mdns({ [option]: ms })).toThrow(refusalOf(option, ms));
    },
  );

  it('take the longest limit a timer holds, and a delay of zero as none', () => {
    expect(dht({ lookupTimeoutMs: LONGEST, maxPublishJitterMs: 0 })).not.toThrow();
    expect(
      mdns({ lookupTimeoutMs: LONGEST, answerGraceMs: LONGEST, minAnswerIntervalMs: 0 }),
    ).not.toThrow();
  });
});

it('releases the caller cancellation listener when a list lookup finishes first', async () => {
  const dht = new MeshDht({ stores: [], addresses: () => [] });
  const controller = new AbortController();
  const add = vi.spyOn(controller.signal, 'addEventListener');
  const remove = vi.spyOn(controller.signal, 'removeEventListener');
  try {
    await dht.latestLists(controller.signal);
    expect(remove.mock.calls.map(([, listener]) => listener)).toEqual(
      add.mock.calls.map(([, listener]) => listener),
    );
    controller.abort();
    await dht.latestLists(controller.signal);
    expect(remove).toHaveBeenCalledTimes(add.mock.calls.length);
  } finally {
    dht.close();
  }
});
