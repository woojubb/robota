/**
 * `/devices add` on a device that holds the signing key and `/devices join` on a new one, each with
 * its own `HOME`, meeting through a relay over WebRTC. The enrolled device then passes the device
 * handshake. A wrong, expired, reused or brute-forced code, a relay in the middle, and a declining
 * operator each leave both devices as they were, and the code is found nowhere but on the two
 * terminals.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  decodeEnrollmentFrame,
  createIdentityContext,
  deriveEnrollmentMaterial,
  enrollmentCommitment,
  generateDeviceKeyAgreementKeyPair,
  generateDeviceSignKeyPair,
  generateEnrollmentCode,
  newEnrollmentContribution,
  signEnrollmentRequest,
  startEnrollmentProof,
  type IEnrollmentAnchorFrame,
  type IEnrollmentBinding,
  type IEnrollmentMaterial,
  type TEnrollmentFrame,
  type TEnrollmentRole,
} from '@robota-sdk/agent-remote-pairing';
import {
  createInMemoryMeshRelayHub,
  dialEnrollment,
  listenForEnrollment,
  type IEnrollmentChannel,
  type IInMemoryMeshRelayHub,
} from '@robota-sdk/agent-transport/webrtc';
import { createDevicesCommandModule } from '@robota-sdk/agent-product/command';
import { scriptedSession, type ScriptedSessionHarness } from '@robota-sdk/agent-framework/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFileCredentialStore } from '../../credentials/file-credential-store.js';
import { ENROLLMENT_CODE_TTL_MS } from '../device-enrollment.js';
import { openDeviceMesh, type IDeviceMeshEndpoint } from '../device-mesh.js';
import { deviceIdentityCredentialKeys } from '../identity-keys.js';
import { readIdentityState } from '../identity-state.js';
import { createDevicesCommandPort, type IDevicesCommandPortOptions } from '../index.js';
import {
  scriptedOperator,
  type IScriptedOperator,
  type IScriptedOperatorOptions,
} from './fake-secret-terminal.js';
import { inProcessDataChannels } from './in-process-data-channel.js';
import { loopbackDataChannel } from './loopback-data-channel.js';
import { filesUnder } from './secret-leak.js';
import { createTestRuntimeContext } from './runtime-context-fixture.js';

import type { ICredentialStore } from '@robota-sdk/agent-core';
import type { IDevicesCommandPort, TDevicesOutcome } from '@robota-sdk/agent-product/command';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';

/**
 * The six digits as they are, except that two different exchanges never show the same ones, which they
 * would once in a million. What is compared here is what the digits cover, not how few of them there are.
 */
vi.mock('@robota-sdk/agent-remote-pairing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@robota-sdk/agent-remote-pairing')>();
  const coveredBy = new Map<string, string>();
  const enrollmentSas: typeof actual.enrollmentSas = async (context, options) => {
    const { binding, request, anchor, contributions } = options;
    const covered = JSON.stringify([
      [binding.fingerprintJoiner, binding.fingerprintExisting, binding.nonceJoiner, binding.nonceExisting],
      [request.name, request.signKey, request.kaKey],
      [anchor.masterPublicKey, anchor.userId],
      [contributions.joiner, contributions.existing],
    ]);
    let digits = await actual.enrollmentSas(context, options);
    while ((coveredBy.get(digits) ?? covered) !== covered) {
      const next = ((Number(digits.replace(' ', '')) + 1) % 1_000_000).toString().padStart(6, '0');
      digits = `${next.slice(0, 3)} ${next.slice(3)}`;
    }
    coveredBy.set(digits, covered);
    return digits;
  };
  return { ...actual, enrollmentSas };
});

interface IHome {
  readonly root: string;
  readonly directory: string;
  readonly store: ICredentialStore;
  readonly productRuntime: ReturnType<typeof createTestRuntimeContext>;
  operator: IScriptedOperator;
}

let world: string;
let previousHome: string | undefined;
const sessions: ScriptedSessionHarness[] = [];
const endpoints: IDeviceMeshEndpoint[] = [];
const cryptoContext = createIdentityContext('test-agent-domain');
/** Limits no run reaches: an exchange that never ends is left to the runner's hang bound. */
const NEVER_MS = 2 ** 30;
/** The peer connections of every enrollment but the one that runs on real WebRTC. */
let loadDataChannel: ReturnType<typeof inProcessDataChannels>;

beforeEach(() => {
  world = mkdtempSync(join(tmpdir(), 'agent-fixture-enrol-'));
  previousHome = process.env.HOME;
  process.env.HOME = world;
  loadDataChannel = inProcessDataChannels();
});

afterEach(async () => {
  vi.useRealTimers();
  for (const endpoint of endpoints.splice(0)) endpoint.close();
  for (const session of sessions.splice(0)) await session.dispose();
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  rmSync(world, { recursive: true, force: true });
});

function makeHome(label: string): IHome {
  const root = join(world, label, '.agent-fixture');
  mkdirSync(root, { recursive: true });
  return {
    root,
    directory: join(root, 'devices'),
    store: createFileCredentialStore(join(root, 'credentials'), { withinRoot: root }),
    productRuntime: createTestRuntimeContext(root),
    operator: scriptedOperator(),
  };
}

type TEnrollmentSeams = Omit<
  NonNullable<IDevicesCommandPortOptions['enrollment']>,
  'loadDataChannel' | 'connectTimeoutMs' | 'stepTimeoutMs'
>;

function portOf(
  home: IHome,
  hub: IInMemoryMeshRelayHub | undefined,
  enrollment: TEnrollmentSeams = {},
  webrtc: 'in-process' | 'loopback' = 'in-process',
): IDevicesCommandPort {
  return createDevicesCommandPort({
    productRuntime: home.productRuntime,
    root: home.root,
    credentials: { store: home.store, describe: () => 'owner-only file (test)' },
    openTerminal: () => home.operator.session,
    openEnrollmentRelay: () => hub?.connect(),
    iceServers: () => undefined,
    enrollment: {
      ...enrollment,
      connectTimeoutMs: NEVER_MS,
      stepTimeoutMs: NEVER_MS,
      loadDataChannel: webrtc === 'loopback' ? loopbackDataChannel : loadDataChannel,
    },
  });
}

/**
 * From here on `setTimeout` runs only as the test advances it, the code's lifetime with it. Nothing
 * that connects two devices may follow before the real timers are back.
 */
function holdTimeouts(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

async function initialized(label: string, hub: IInMemoryMeshRelayHub): Promise<IHome> {
  const home = makeHome(label);
  expect((await portOf(home, hub).init({ name: label })).ok).toBe(true);
  return home;
}

function operate(home: IHome, options: IScriptedOperatorOptions): IScriptedOperator {
  home.operator = scriptedOperator(options);
  return home.operator;
}

function reason<T>(outcome: TDevicesOutcome<T>): string {
  return outcome.ok ? 'ok' : outcome.reason;
}

function snapshot(home: IHome): string {
  return JSON.stringify(
    readIdentityState(home.productRuntime.cryptoContext, home.directory) ?? null,
  );
}

/** An operator who says yes only when the other device's screen shows the same digits. */
function comparing(other: () => IHome): (sas: string | undefined) => Promise<string> {
  return async (sas) => ((await other().operator.sasShown) === sas ? 'yes' : 'no');
}

/** The frames of an enrollment channel, one at a time, and its proof. */
function attackerSide(
  channel: IEnrollmentChannel,
  role: TEnrollmentRole,
  material: IEnrollmentMaterial,
) {
  const queue: unknown[] = [];
  const waiters: ((frame: unknown) => void)[] = [];
  channel.onFrame((frame) => {
    const waiter = waiters.shift();
    if (waiter !== undefined) waiter(frame);
    else queue.push(frame);
  });
  const next = (): Promise<unknown> =>
    queue.length > 0
      ? Promise.resolve(queue.shift())
      : new Promise((resolve) => waiters.push(resolve));
  const proof = startEnrollmentProof(cryptoContext, {
    role,
    material,
    localFingerprint: channel.localFingerprint,
    remoteFingerprint: channel.remoteFingerprint,
    send: (frame) => channel.send(frame),
    timeoutMs: NEVER_MS,
  });
  void (async () => {
    proof.onFrame(await next());
    proof.onFrame(await next());
  })();
  const nextFrame = async (): Promise<TEnrollmentFrame> => {
    const decoded = decodeEnrollmentFrame(cryptoContext, await next());
    if (!decoded.ok) throw new Error(`unexpected frame (${decoded.field})`);
    return decoded.frame;
  };
  return { next: nextFrame, binding: proof.result, held: () => queue.length };
}

/** Run `add` on `existing`; once its code is on screen, `whenShown` runs with it. */
async function adding<T>(
  existing: IHome,
  port: IDevicesCommandPort,
  whenShown: (code: string) => Promise<T>,
  operatorOptions: IScriptedOperatorOptions = {},
): Promise<{ added: Awaited<ReturnType<IDevicesCommandPort['add']>>; joined: T }> {
  let joined!: Promise<T>;
  let shown!: () => void;
  const codeShown = new Promise<void>((resolve) => (shown = resolve));
  operate(existing, {
    ...operatorOptions,
    onCodeShown: (code) => {
      joined = whenShown(code);
      shown();
    },
  });
  const added = await port.add();
  await codeShown;
  return { added, joined: await joined };
}

describe('/devices add and /devices join between two HOMEs', () => {
  it('enrols the new device over WebRTC, which then passes the device handshake; the code is nowhere else', async () => {
    const hub = createInMemoryMeshRelayHub();
    const laptop = await initialized('laptop', hub);
    const desktop = makeHome('desktop');
    const terminal = {
      canHandoffTerminal: true,
      runWithTerminal: <T>(work: () => Promise<T>) => work(),
    };
    const atLaptop = scriptedSession({
      turns: [{ text: 'laptop answer' }],
      persistence: true,
      terminalHandoff: terminal,
      commandModules: [createDevicesCommandModule(portOf(laptop, hub, {}, 'loopback'))],
    });
    const atDesktop = scriptedSession({
      turns: [{ text: 'desktop answer' }],
      persistence: true,
      terminalHandoff: terminal,
      commandModules: [createDevicesCommandModule(portOf(desktop, hub, {}, 'loopback'))],
    });
    sessions.push(atLaptop, atDesktop);

    let code = '';
    let joining!: Promise<ICommandResult | null>;
    operate(laptop, {
      onCodeShown: (shown) => {
        code = shown;
        operate(desktop, { code: () => shown });
        joining = atDesktop.command('devices', 'join desktop');
      },
    });
    const added = await atLaptop.command('devices', 'add');
    const joined = await joining;
    expect(added?.success).toBe(true);
    expect(added?.message).toMatch(/Enrolled desktop/);
    expect(joined?.success).toBe(true);
    expect(joined?.message).toMatch(/Joined the devices/);

    const laptopState = readIdentityState(laptop.productRuntime.cryptoContext, laptop.directory)!;
    const desktopState = readIdentityState(
      desktop.productRuntime.cryptoContext,
      desktop.directory,
    )!;
    expect(laptopState.roster.devices.map((d) => d.name).sort()).toEqual(['desktop', 'laptop']);
    expect(desktopState.deviceCertificate.name).toBe('desktop');
    expect(desktopState.holdsSigningKey).toBe(false);
    expect(desktopState.masterPublicKey).toBe(laptopState.masterPublicKey);
    expect(desktopState.roster.seq).toBe(laptopState.roster.seq);
    // Both operators were shown the same short string.
    expect(desktop.operator.shownSas()).toMatch(/^\d{3} \d{3}$/);
    expect(laptop.operator.shownSas()).toBe(desktop.operator.shownSas());

    // The desktop has an identity now; joining again is refused.
    const again = await atDesktop.command('devices', 'join');
    expect(again?.success).toBe(false);
    await atLaptop.submit('hello after enrolling');
    await atDesktop.submit('hello after joining');

    // The two devices now admit each other with the device handshake.
    const open = async (home: IHome) => {
      const endpoint = await openDeviceMesh({
        root: home.root,
        cryptoContext: home.productRuntime.cryptoContext,
        credentialServiceNamespace: home.productRuntime.config.credentials.serviceNamespace,
        store: home.store,
        relay: hub.connect(),
        loadDataChannel: loopbackDataChannel,
        connectTimeoutMs: NEVER_MS,
        handshakeTimeoutMs: NEVER_MS,
      });
      endpoints.push(endpoint);
      return endpoint.node;
    };
    const [laptopNode, desktopNode] = [await open(laptop), await open(desktop)];
    const desktopId = desktopState.deviceCertificate.deviceId;
    const laptopId = laptopState.deviceCertificate.deviceId;
    const [toDesktop, toLaptop] = await Promise.all([
      laptopNode.connect(desktopId, NEVER_MS),
      desktopNode.connect(laptopId, NEVER_MS),
    ]);
    expect(toDesktop.admission.deviceId).toBe(desktopId);
    expect(toLaptop.admission.deviceId).toBe(laptopId);

    // The code was on the two terminals and nowhere else.
    const canonical = code.replace(/-/g, '');
    const groups = code.split('-');
    const fragments = [code, canonical, ...groups.slice(1).map((g, i) => `${groups[i]}-${g}`)];
    expect(laptop.operator.everything()).toContain(code);
    const places: Array<[string, string]> = [
      ...[atLaptop, atDesktop].flatMap((session, i): Array<[string, string]> => [
        [`requests ${i}`, JSON.stringify(session.requests)],
        [`history ${i}`, JSON.stringify(session.history())],
        [`log ${i}`, JSON.stringify(session.sessionLog())],
        [`record ${i}`, JSON.stringify(session.sessionRecord() ?? null)],
        [`transcript ${i}`, session.transcript()],
        [`events ${i}`, JSON.stringify(session.emittedEvents('user_message'))],
        ...filesUnder(session.cwd).map((f): [string, string] => [f.path, f.text]),
      ]),
      ['results', JSON.stringify([added, joined, again])],
      ...filesUnder(world).map((f): [string, string] => [f.path, f.text]),
    ];
    expect(atLaptop.requests.length + atDesktop.requests.length).toBe(2);
    for (const [where, text] of places) {
      expect({ where, leaked: fragments.filter((f) => text.includes(f)) }).toEqual({
        where,
        leaked: [],
      });
    }
  });

  it('refuses a wrong code, and keeps its own until the lifetime ends', async () => {
    const hub = createInMemoryMeshRelayHub();
    const laptop = await initialized('laptop', hub);
    const desktop = makeHome('desktop');
    const before = snapshot(laptop);
    holdTimeouts();
    let shown!: (code: string) => void;
    const codeShown = new Promise<string>((resolve) => (shown = resolve));
    operate(laptop, { onCodeShown: shown });
    let ended: string | undefined;
    const adding = portOf(laptop, hub)
      .add()
      .then((outcome) => (ended = reason(outcome)));
    const code = await codeShown;
    const wrong = code.startsWith('0') ? `1${code.slice(1)}` : `0${code.slice(1)}`;
    operate(desktop, { code: () => wrong });
    expect(reason(await portOf(desktop, hub).join({ name: 'desktop' }))).toBe('code-not-accepted');

    await vi.advanceTimersByTimeAsync(ENROLLMENT_CODE_TTL_MS - 1);
    expect(ended).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBe('enrollment-expired');
    await adding;

    const late = makeHome('late');
    operate(late, { code: () => code });
    expect(reason(await portOf(late, hub).join({}))).toBe('code-not-accepted');
    expect(snapshot(laptop)).toBe(before);
    expect(
      readIdentityState(desktop.productRuntime.cryptoContext, desktop.directory),
    ).toBeUndefined();
    expect(
      await desktop.store.get(
        deviceIdentityCredentialKeys(desktop.productRuntime.config.credentials.serviceNamespace)
          .deviceSign,
      ),
    ).toBeUndefined();
  });

  it('refuses a code already used', async () => {
    const hub = createInMemoryMeshRelayHub();
    const laptop = await initialized('laptop', hub);

    const desktop = makeHome('desktop');
    let usedCode = '';
    const used = await adding(laptop, portOf(laptop, hub), (code) => {
      usedCode = code;
      operate(desktop, { code: () => code });
      return portOf(desktop, hub).join({ name: 'desktop' });
    });
    expect(reason(used.added)).toBe('ok');
    expect(reason(used.joined)).toBe('ok');
    const replay = makeHome('replay');
    operate(replay, { code: () => usedCode });
    expect(reason(await portOf(replay, hub).join({}))).toBe('code-not-accepted');
    expect(
      readIdentityState(replay.productRuntime.cryptoContext, replay.directory),
    ).toBeUndefined();
    expect(
      readIdentityState(laptop.productRuntime.cryptoContext, laptop.directory)!.roster.devices,
    ).toHaveLength(2);
  });

  it('a relay in the middle cannot enrol anyone: the proof is bound to the DTLS fingerprints', async () => {
    // The relay terminates WebRTC toward each side and forwards every frame between them.
    const towardLaptop = createInMemoryMeshRelayHub();
    const towardDesktop = createInMemoryMeshRelayHub();
    const laptop = await initialized('laptop', towardLaptop);
    const desktop = makeHome('desktop');
    const before = snapshot(laptop);
    const relays = [towardLaptop.connect(), towardDesktop.connect()];
    const { added, joined } = await adding(
      laptop,
      portOf(laptop, towardLaptop, { maxFailedAttempts: 1 }),
      async (code) => {
        // A relay sees the topics; it is handed them here, and never the keys.
        const { existingInbox, joinerInbox } = await deriveEnrollmentMaterial(cryptoContext, code);
        const listener = listenForEnrollment({
          relay: relays[1]!,
          inbound: existingInbox,
          outbound: joinerInbox,
          loadDataChannel,
          connectTimeoutMs: NEVER_MS,
          onChannel: (fromDesktop: IEnrollmentChannel) => {
            void dialEnrollment({
              relay: relays[0]!,
              inbound: joinerInbox,
              outbound: existingInbox,
              loadDataChannel,
              connectTimeoutMs: NEVER_MS,
            }).then((toLaptop) => {
              fromDesktop.onFrame((frame) => toLaptop.send(frame));
              toLaptop.onFrame((frame) => fromDesktop.send(frame));
              fromDesktop.onClose(() => toLaptop.close());
              toLaptop.onClose(() => fromDesktop.close());
            });
          },
        });
        operate(desktop, { code: () => code });
        try {
          return await portOf(desktop, towardDesktop).join({ name: 'desktop' });
        } finally {
          listener.close();
        }
      },
    );
    for (const relay of relays) relay.close();
    expect(reason(joined)).toBe('code-not-accepted');
    expect(reason(added)).toBe('too-many-attempts');
    expect(snapshot(laptop)).toBe(before);
    expect(
      readIdentityState(desktop.productRuntime.cryptoContext, desktop.directory),
    ).toBeUndefined();
  });

  it('bounds guessing: after failed proofs the code stops working, even for the right device', async () => {
    const hub = createInMemoryMeshRelayHub();
    const laptop = await initialized('laptop', hub);
    const desktop = makeHome('desktop');
    const before = snapshot(laptop);
    /**
     * Someone who learned the topics (the relay) guesses the key once. The laptop takes one attempt at
     * a time and ignores an offer while one is open, so each guess waits for the laptop to close it:
     * the laptop counts the failure in the same step, and the next guess is then heard.
     */
    const guessOnce = async (code: string): Promise<string> => {
      const right = await deriveEnrollmentMaterial(cryptoContext, code);
      const guess = await deriveEnrollmentMaterial(cryptoContext, '0000000000000000000000000');
      const material = { ...right, proofKey: guess.proofKey, sasKey: guess.sasKey };
      const relay = hub.connect();
      try {
        const channel = await dialEnrollment({
          relay,
          inbound: material.joinerInbox,
          outbound: material.existingInbox,
          loadDataChannel,
          connectTimeoutMs: NEVER_MS,
        });
        const closedByLaptop = new Promise<void>((resolve) => channel.onClose(resolve));
        const proved = await attackerSide(channel, 'joiner', material).binding.then(
          () => 'accepted',
          () => 'refused',
        );
        await closedByLaptop;
        return proved;
      } finally {
        relay.close();
      }
    };
    let shownCode = '';
    const { added, joined: guesses } = await adding(
      laptop,
      portOf(laptop, hub, { maxFailedAttempts: 3 }),
      async (code) => {
        shownCode = code;
        const results: string[] = [];
        for (let i = 0; i < 3; i += 1) results.push(await guessOnce(code));
        return results;
      },
    );
    expect(guesses).toEqual(['refused', 'refused', 'refused']);
    expect(reason(added)).toBe('too-many-attempts');
    // The right device, with the right code, once the laptop has given up on it.
    operate(desktop, { code: () => shownCode });
    expect(reason(await portOf(desktop, hub).join({ name: 'desktop' }))).toBe('code-not-accepted');
    expect(snapshot(laptop)).toBe(before);
    expect(
      readIdentityState(desktop.productRuntime.cryptoContext, desktop.directory),
    ).toBeUndefined();
  });

  it('someone who knows the code and sits in the middle cannot make the two screens agree', async () => {
    // They pass both proofs, and choose everything they may; the commitments keep them from choosing the digits.
    const towardLaptop = createInMemoryMeshRelayHub();
    const towardDesktop = createInMemoryMeshRelayHub();
    const laptop = await initialized('laptop', towardLaptop);
    const desktop = makeHome('desktop');
    const before = snapshot(laptop);
    const relays = [towardLaptop.connect(), towardDesktop.connect()];
    let attacking: Promise<void> = Promise.resolve();
    // Waiting at the desktop's side before the desktop dials; a relay sees these topics anyway.
    const attack = async (material: IEnrollmentMaterial): Promise<void> => {
      const fromDesktop = new Promise<IEnrollmentChannel>((resolve) => {
        const listener = listenForEnrollment({
          relay: relays[1]!,
          inbound: material.existingInbox,
          outbound: material.joinerInbox,
          loadDataChannel,
          connectTimeoutMs: NEVER_MS,
          onChannel: (channel) => {
            listener.close();
            resolve(channel);
          },
        });
      });
      const toLaptop = await dialEnrollment({
        relay: relays[0]!,
        inbound: material.joinerInbox,
        outbound: material.existingInbox,
        loadDataChannel,
        connectTimeoutMs: NEVER_MS,
      });
      const laptopSide = attackerSide(toLaptop, 'joiner', material);
      const laptopBinding: IEnrollmentBinding = await laptopSide.binding;
      // Toward the laptop: a request for the attacker's own keys.
      const sign = await generateDeviceSignKeyPair(false);
      const ka = await generateDeviceKeyAgreementKeyPair(false);
      const fields = {
        name: 'desktop',
        signKey: Buffer.from(await crypto.subtle.exportKey('spki', sign.publicKey)).toString(
          'base64url',
        ),
        kaKey: Buffer.from(await crypto.subtle.exportKey('spki', ka.publicKey)).toString(
          'base64url',
        ),
      };
      const mine = newEnrollmentContribution();
      toLaptop.send(
        await signEnrollmentRequest(cryptoContext, {
          binding: laptopBinding,
          signPrivateKey: sign.privateKey,
          ...fields,
          commit: await enrollmentCommitment(cryptoContext, laptopBinding, mine),
        }),
      );
      const laptopAnchor = (await laptopSide.next()) as IEnrollmentAnchorFrame;
      // Toward the desktop: the laptop's own anchor, and a contribution of the attacker's.
      const desktopChannel = await fromDesktop;
      const desktopSide = attackerSide(desktopChannel, 'existing', material);
      await desktopSide.binding;
      await desktopSide.next();
      desktopChannel.send({ ...laptopAnchor, contribution: newEnrollmentContribution() });
      await desktopSide.next();
      toLaptop.send({ t: 'en-reveal', contribution: mine });
      toLaptop.send({ t: 'en-confirmed' });
      // Both operators say no, and each side then waits for the other end to hang up.
      expect(await laptopSide.next()).toEqual({ t: 'en-declined' });
      toLaptop.close();
      expect(await desktopSide.next()).toEqual({ t: 'en-declined' });
      desktopChannel.close();
    };
    const { added, joined } = await adding(
      laptop,
      portOf(laptop, towardLaptop),
      async (code) => {
        attacking = attack(await deriveEnrollmentMaterial(cryptoContext, code));
        operate(desktop, { code: () => code, joinAnswer: comparing(() => laptop) });
        return portOf(desktop, towardDesktop).join({ name: 'desktop' });
      },
      { enrolAnswer: comparing(() => desktop) },
    );
    await attacking;
    for (const relay of relays) relay.close();
    // The operators see different digits and both decline.
    expect(laptop.operator.shownSas()).not.toBe(desktop.operator.shownSas());
    expect(reason(added)).toBe('enrollment-declined');
    expect(reason(joined)).toBe('enrollment-declined');
    expect(snapshot(laptop)).toBe(before);
    expect(
      readIdentityState(desktop.productRuntime.cryptoContext, desktop.directory),
    ).toBeUndefined();
    expect(
      await desktop.store.get(
        deviceIdentityCredentialKeys(desktop.productRuntime.config.credentials.serviceNamespace)
          .deviceSign,
      ),
    ).toBeUndefined();
  });

  it('neither side reveals what the digits cover before the frame it waits for', async () => {
    // Someone who knows the code sends something else in that frame's place: the side refuses and
    // closes, and everything it had sent has arrived by then.
    const hub = createInMemoryMeshRelayHub();
    const laptop = await initialized('laptop', hub);
    const desktop = makeHome('desktop');

    const { added, joined: afterProof } = await adding(
      laptop,
      portOf(laptop, hub),
      async (code) => {
        const material = await deriveEnrollmentMaterial(cryptoContext, code);
        const relay = hub.connect();
        const channel = await dialEnrollment({
          relay,
          inbound: material.joinerInbox,
          outbound: material.existingInbox,
          loadDataChannel,
          connectTimeoutMs: NEVER_MS,
        });
        const side = attackerSide(channel, 'joiner', material);
        await side.binding;
        const closed = new Promise<void>((resolve) => channel.onClose(resolve));
        channel.send({ t: 'en-confirmed' });
        await closed;
        relay.close();
        return side.held();
      },
    );
    expect(afterProof).toBe(0);
    expect(reason(added)).toBe('enrollment-failed');

    const code = generateEnrollmentCode();
    const material = await deriveEnrollmentMaterial(cryptoContext, code);
    const relay = hub.connect();
    const afterRequest = new Promise<number>((resolve, reject) => {
      const listener = listenForEnrollment({
        relay,
        inbound: material.existingInbox,
        outbound: material.joinerInbox,
        loadDataChannel,
        connectTimeoutMs: NEVER_MS,
        onChannel: (channel) => {
          listener.close();
          const side = attackerSide(channel, 'existing', material);
          const closed = new Promise<void>((done) => channel.onClose(done));
          void side.binding
            .then(() => side.next())
            .then(async () => {
              channel.send({ t: 'en-stored' });
              await closed;
              resolve(side.held());
            })
            .catch(reject);
        },
      });
    });
    operate(desktop, { code: () => code });
    const joined = await portOf(desktop, hub).join({ name: 'desktop' });
    expect(await afterRequest).toBe(0);
    relay.close();
    expect(reason(joined)).toBe('enrollment-failed');
  });

  it("stores nothing and issues nothing when the new device's operator declines", async () => {
    const hub = createInMemoryMeshRelayHub();
    const laptop = await initialized('laptop', hub);
    const desktop = makeHome('desktop');
    const before = snapshot(laptop);
    const { added, joined } = await adding(laptop, portOf(laptop, hub), (code) => {
      operate(desktop, { code: () => code, joinAnswer: 'no' });
      return portOf(desktop, hub).join({ name: 'desktop' });
    });
    expect(reason(joined)).toBe('enrollment-declined');
    expect(reason(added)).toBe('enrollment-declined');
    expect(snapshot(laptop)).toBe(before);
    expect(
      readIdentityState(desktop.productRuntime.cryptoContext, desktop.directory),
    ).toBeUndefined();
    expect(
      await desktop.store.get(
        deviceIdentityCredentialKeys(desktop.productRuntime.config.credentials.serviceNamespace)
          .deviceSign,
      ),
    ).toBeUndefined();
  });

  it('issues nothing when the operator declines', async () => {
    const hub = createInMemoryMeshRelayHub();
    const laptop = await initialized('laptop', hub);
    const desktop = makeHome('desktop');
    const before = snapshot(laptop);
    const { added, joined } = await adding(
      laptop,
      portOf(laptop, hub),
      (code) => {
        operate(desktop, { code: () => code });
        return portOf(desktop, hub).join({ name: 'desktop' });
      },
      { enrolAnswer: 'no' },
    );
    expect(reason(added)).toBe('enrollment-declined');
    expect(reason(joined)).toBe('enrollment-declined');
    expect(laptop.operator.shownSas()).toBe(desktop.operator.shownSas());
    expect(snapshot(laptop)).toBe(before);
    expect(
      readIdentityState(desktop.productRuntime.cryptoContext, desktop.directory),
    ).toBeUndefined();
    expect(
      await desktop.store.get(
        deviceIdentityCredentialKeys(desktop.productRuntime.config.credentials.serviceNamespace)
          .deviceSign,
      ),
    ).toBeUndefined();
  });

  it('refuses without an interactive terminal, without a relay, and a code typed as an argument', async () => {
    const hub = createInMemoryMeshRelayHub();
    const laptop = await initialized('laptop', hub);
    const desktop = makeHome('desktop');
    const headless = (home: IHome): IDevicesCommandPort =>
      createDevicesCommandPort({
        root: home.root,
        productRuntime: home.productRuntime,
        credentials: { store: home.store, describe: () => undefined },
        openTerminal: () => undefined,
        openEnrollmentRelay: () => hub.connect(),
      });
    expect(reason(await headless(laptop).add())).toBe('no-terminal');
    expect(reason(await headless(desktop).join({}))).toBe('no-terminal');
    expect(reason(await portOf(laptop, undefined).add())).toBe('no-relay');
    expect(reason(await portOf(desktop, undefined).join({}))).toBe('no-relay');
    expect(reason(await portOf(desktop, hub).join({ name: 'ABCDE-FGHJK-MNPQR-STVWX-YZ012' }))).toBe(
      'code-on-command-line',
    );
    // ctrl-C while waiting for the new device ends the enrollment and changes nothing.
    const before = snapshot(laptop);
    operate(laptop, { cancelWaiting: true });
    holdTimeouts();
    expect(reason(await portOf(laptop, hub).add())).toBe('cancelled');
    // Ended before its lifetime, the code leaves no timer behind.
    expect(vi.getTimerCount()).toBe(0);
    expect(snapshot(laptop)).toBe(before);
    expect(
      readIdentityState(desktop.productRuntime.cryptoContext, desktop.directory),
    ).toBeUndefined();
  });
});
