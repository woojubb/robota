/**
 * The device mesh as an interactive session runs it: opened at startup when the user settings turn
 * it on and this device has an identity — or as soon as `/devices` gives it one — and closed on exit,
 * or once another session of this device took it over.
 *
 * Every admitted link is wired to the same receive paths as a session on this host: messages become
 * peer turns with no authority, files are kept aside and hand-offs saved unstarted, each only with the
 * operator's yes at this machine's terminal. The setting is read from the user settings alone, so a
 * project cannot open this machine to the user's other devices.
 */
import { join } from 'node:path';

import { readSettings } from '@robota-sdk/agent-framework/node';
import {
  MeshLinkEndedError,
  MeshRelayNeededError,
  WsMeshRelayClient,
  type IMeshRelay,
} from '@robota-sdk/agent-transport/webrtc';

import { holdExclusiveFileLock } from '../credentials/exclusive-file-lock.js';
import { createHostCredentialStore } from '../credentials/select-credential-store.js';
import { describeReceived } from '../peer-files/receiving.js';
import { productUserSettingsPath } from '../product/user-settings.js';
import { userLocalStorageRoot } from '../product/user-paths.js';
import { SECURE_SURFACES, startListener } from '@robota-sdk/agent-local-host';
import { productSecureMode } from '../product/session-sealing.js';
import {
  openDeviceMesh,
  type IDeviceMeshEndpoint,
  type IDeviceMeshLanOptions,
  type IOpenDeviceMeshOptions,
} from './device-mesh.js';
import { readIdentityState } from './identity-state.js';
import { describeLinkEnd } from './link-end.js';
import {
  acceptDeviceChannels,
  handoffToDevice,
  sendFileToDevice,
  type IDeviceFileSendResult,
} from './mesh-files.js';
import { MeshMessaging } from './mesh-messaging.js';
import { parseMeshSettings, type IMeshSettings } from './mesh-settings.js';

import type { IHandoffArrival } from '../handoff/handoff-receiving.js';
import type { TReceiveHandoffOutcome } from '../handoff/handoff-receive.js';
import type { IPushHandoffOptions, IPushHandoffResult } from '../handoff/handoff-push.js';
import type { IOutgoingFile } from '../peer-files/outgoing-file.js';
import type { IPeerIngressPort, IPeerSendOptions } from '../remote-control/local-peer-messaging.js';
import type { IDevicesMeshStatus } from '@robota-sdk/agent-product/command';
import type { ICredentialStore } from '@robota-sdk/agent-core';
import type { ILinkedDeviceSummary } from '@robota-sdk/agent-framework';
import type {
  IOperatorApprover,
  IPeerMessageAck,
} from '@robota-sdk/agent-interface/session-mobility';
import type { IDeviceMeshLink, IDeviceMeshRefusal } from '@robota-sdk/agent-transport/webrtc';
import type { ICliRuntimeContext } from '../product/runtime-context.js';

export interface IDeviceMeshHostOptions {
  readonly productRuntime: ICliRuntimeContext;
  /** Where things are said to the operator. */
  readonly report: (message: string) => void;
  /** Defaults to the configured user storage root. */
  readonly root?: string;
  /** Defaults to the host credential store. */
  readonly store?: ICredentialStore;
  /** The user settings' `transports`; defaults to the user settings file, never a project's. */
  readonly readTransports?: () => unknown;
  /** Test seam: open the endpoint. */
  readonly open?: (options: IOpenDeviceMeshOptions) => Promise<IDeviceMeshEndpoint>;
  /**
   * The user's own relay; defaults to one at `transports.webrtc.options.relayUrl`, the relay
   * `/remote-control` uses, when that is set.
   */
  readonly relay?: (onError: (error: Error) => void) => IMeshRelay | undefined;
  /** Test seam: the local network, or `false` for none. Defaults to mDNS and remembered addresses. */
  readonly lan?: IDeviceMeshLanOptions | false;
}

/** What the live session gives the mesh once there is one. */
export interface IDeviceMeshBinding {
  readonly ingress?: IPeerIngressPort;
  readonly handoff?: {
    readonly receive: (arrival: IHandoffArrival) => Promise<TReceiveHandoffOutcome>;
    readonly onOutcome: (fromDeviceId: string, outcome: TReceiveHandoffOutcome) => void;
  };
}

export interface IDeviceMeshHost {
  /** Open the mesh if the settings turn it on; never throws. */
  start(options: { readonly operatorApprover?: IOperatorApprover }): Promise<void>;
  /**
   * `/devices` changed this device's identity or lists: open the mesh for a new identity, or put the
   * new lists in force on the open one, which pushes them to the linked devices. Nothing before
   * `start`; never throws.
   */
  identityChanged(): Promise<void>;
  bind(binding: IDeviceMeshBinding): void;
  status(): IDevicesMeshStatus;
  /** The devices linked now. */
  devices(): readonly ILinkedDeviceSummary[];
  isLinked(deviceId: string): boolean;
  /** This device's id while the mesh is open. */
  ownDeviceId(): string | undefined;
  send(deviceId: string, text: string, options?: IPeerSendOptions): Promise<IPeerMessageAck>;
  sendFile(deviceId: string, file: IOutgoingFile): Promise<IDeviceFileSendResult>;
  /** Rejects when `deviceId` is not linked. */
  handoff(
    deviceId: string,
    options: Omit<IPushHandoffOptions, 'openChannel' | 'carrierBinding'>,
  ): Promise<IPushHandoffResult>;
  close(): void;
}

interface ILinked {
  readonly link: IDeviceMeshLink;
  readonly name: string | undefined;
  readonly stop: () => void;
}

function userTransports(productRuntime: ICliRuntimeContext): unknown {
  return readSettings(productUserSettingsPath(productRuntime)).transports;
}

/** `transports.webrtc.options.relayUrl`, when set. */
function relayUrlOf(transports: unknown): string | undefined {
  const webrtc = (transports as { webrtc?: { options?: { relayUrl?: unknown } } } | undefined)
    ?.webrtc;
  const url = typeof webrtc === 'object' && webrtc !== null ? webrtc.options?.relayUrl : undefined;
  return typeof url === 'string' && url.length > 0 ? url : undefined;
}

/**
 * Whether the mesh reaches beyond the local network: public discovery, or a TURN relay — this
 * device's own for its other devices, the user's TURN servers, or relayed connections only.
 */
function hasInternet(settings: IMeshSettings): boolean {
  const { dht, pkarrRelays, nostrRelays, relay, turnServers, relayOnly } = settings.internet;
  return (
    dht ||
    pkarrRelays.length > 0 ||
    nostrRelays.length > 0 ||
    relay.serve ||
    turnServers.length > 0 ||
    relayOnly
  );
}

function servers(count: number): string {
  return `${count} TURN server${count === 1 ? '' : 's'} of yours`;
}

/** How this device finds the others, in the operator's words. */
function describeSources(
  settings: IMeshSettings,
  lan: boolean,
  ownRelay: boolean,
): readonly string[] {
  const { dht, pkarrRelays, nostrRelays, relay, turnServers, relayOnly } = settings.internet;
  const turn = turnServers.length > 0 ? `, then ${servers(turnServers.length)}` : '';
  return [
    ...(lan ? ['the local network (mDNS, remembered addresses)'] : []),
    ...(dht ? ['the Mainline DHT'] : []),
    ...(!dht && pkarrRelays.length > 0 ? [`${pkarrRelays.length} pkarr relays`] : []),
    ...(nostrRelays.length > 0 ? [`${nostrRelays.length} Nostr relays`] : []),
    ...(ownRelay ? ['your own relay'] : []),
    ...(relayOnly
      ? [`relays only: the relays your devices run${turn}`]
      : turnServers.length > 0
        ? [`${servers(turnServers.length)} when no direct path works`]
        : []),
    ...(relay.serve ? [`your relay for your other devices, on port ${relay.port}`] : []),
  ];
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * What a refusal is told apart by when it comes again: how the attempt ended and how far it got. Not
 * its text, which carries what that one connection went through and differs each time.
 */
function refusalKind({ end, error }: IDeviceMeshRefusal): string {
  if (error instanceof MeshRelayNeededError) return 'relay';
  return error instanceof MeshLinkEndedError ? `${end}/${error.stage}` : end;
}

/** Why a device was refused, and what to change when a relay is what it lacks. */
function describeRefusal({ end, error }: IDeviceMeshRefusal): string {
  if (error instanceof MeshRelayNeededError) {
    return `${error.message} See \`transports.mesh.options.relay\` and \`turnServers\`.`;
  }
  if (error instanceof MeshLinkEndedError) return describeLinkEnd(error);
  return error === undefined ? end : message(error);
}

/** How long to try for the device's mesh before deciding another session holds it. */
const HOLD_ATTEMPT_MS = 250;

/**
 * Hold `path` exclusively until the returned function is called — which removes the lock before it
 * returns — or `undefined` when another live holder has it. A holder that died is taken over once
 * its lock goes stale; so is one that stalled that long, which `onLost` then tells.
 */
async function holdUntilReleased(
  path: string,
  onLost: () => void,
): Promise<(() => void) | undefined> {
  try {
    const lock = await holdExclusiveFileLock(path, { timeoutMs: HOLD_ATTEMPT_MS, onLost });
    return () => lock.release();
  } catch {
    // allow-fallback: held elsewhere; the caller says so
    return undefined;
  }
}

/** Said when the mesh is on but this device has no identity to open it with. */
export const NO_IDENTITY_FOR_MESH =
  'The device mesh is on in your settings, but this device has no identity yet. If you already have ' +
  'a linked device, run `/devices add` there and `/devices join` here, typing the code it ' +
  'shows. Run `/devices init` only for your first device: it creates a separate identity that can ' +
  'never link to your other devices. The mesh opens as soon as this device has an identity.';

const TAKEN_OVER =
  'another session on this device took it over while this one was stalled (e.g. the machine ' +
  'slept); your devices link there now';

function notLinked(deviceId: string): string {
  return `device ${deviceId} is not linked right now. Run /peers to see which are.`;
}

export function createDeviceMeshHost(options: IDeviceMeshHostOptions): IDeviceMeshHost {
  const root = options.root ?? userLocalStorageRoot(options.productRuntime);
  const links = new Map<string, ILinked>();
  let binding: IDeviceMeshBinding = {};
  let state: IDevicesMeshStatus['state'] = 'off';
  let reason: string | undefined;
  let sources: readonly string[] = [];
  let endpoint: IDeviceMeshEndpoint | undefined;
  let ownRelay: IMeshRelay | undefined;
  let own: string | undefined;
  let closed = false;
  let relayErrorSaid = false;
  let internetErrorSaid = false;
  /** The kinds of refusal already said of each device, until it links. */
  const refusalsSaid = new Map<string, Set<string>>();
  /** Lets go of this device's mesh, held while this session has it open. */
  let release: (() => void) | undefined;
  /** What startup asked for, once it has: an identity created later opens the mesh with it. */
  let started: { readonly operatorApprover?: IOperatorApprover } | undefined;

  const report = (text: string): void => {
    try {
      options.report(text);
    } catch {
      // allow-fallback: there is nowhere left to report a reporter that throws.
    }
  };
  const messaging = new MeshMessaging({ ingress: () => binding.ingress, report });

  const letGo = (): void => {
    release?.();
    release = undefined;
  };

  const fail = (why: string): void => {
    letGo();
    state = 'failed';
    reason = why;
    report(`The device mesh could not start: ${why}`);
  };

  const nameOf = (deviceId: string): string | undefined => {
    try {
      return readIdentityState(
        options.productRuntime.cryptoContext,
        join(root, 'devices'),
      )?.roster.devices.find((device) => device.deviceId === deviceId)?.name;
    } catch {
      // allow-fallback: the name is display only
      return undefined;
    }
  };

  const adopt = (link: IDeviceMeshLink, self: string): void => {
    const deviceId = link.admission.deviceId;
    refusalsSaid.delete(deviceId);
    links.get(deviceId)?.stop();
    const offMessages = messaging.attach(link);
    const offChannels = acceptDeviceChannels(link, {
      files: {
        root,
        onOutcome: (outcome) => report(describeReceived(`device ${deviceId}`, outcome)),
      },
      handoff: {
        deviceId: self,
        receive: async (arrival) => {
          const handoff = binding.handoff;
          if (handoff === undefined) {
            arrival.channel.close();
            return {
              received: false,
              reason: 'closed',
              detail: 'no session is ready to take it here',
            };
          }
          return handoff.receive(arrival);
        },
        onOutcome: (outcome) => binding.handoff?.onOutcome(deviceId, outcome),
      },
    });
    const entry: ILinked = {
      link,
      name: nameOf(deviceId),
      stop: () => {
        offMessages();
        offChannels();
        offClose();
      },
    };
    const offClose = link.onClose(() => {
      if (links.get(deviceId) !== entry) return;
      entry.stop();
      links.delete(deviceId);
      // The transport closes an old link before handing us its replacement.
      const end = link.closeCause;
      if (end === undefined || (end.end === 'closed' && end.cause === undefined)) return;
      report(`${entry.name ?? `device ${deviceId}`} is no longer linked: ${describeLinkEnd(end)}`);
    });
    links.set(deviceId, entry);
  };

  const linkOf = (deviceId: string): IDeviceMeshLink | undefined => links.get(deviceId)?.link;

  const shut = (): void => {
    for (const entry of links.values()) entry.stop();
    links.clear();
    endpoint?.close();
    endpoint = undefined;
    ownRelay?.close();
    ownRelay = undefined;
    own = undefined;
    letGo();
  };

  /** Another session took this device's mesh over: close it here, and say why. */
  const lost = (): void => {
    release = undefined;
    if (closed) return;
    const wasOpen = state === 'on';
    shut();
    state = 'failed';
    reason = TAKEN_OVER;
    report(`The device mesh ${wasOpen ? 'closed here' : 'did not open here'}: ${TAKEN_OVER}.`);
  };

  const start = async ({
    operatorApprover,
  }: {
    readonly operatorApprover?: IOperatorApprover;
  }): Promise<void> => {
    started = operatorApprover !== undefined ? { operatorApprover } : {};
    if (closed || state !== 'off') return;
    let settings: IMeshSettings;
    let transports: unknown;
    try {
      transports = (options.readTransports ?? (() => userTransports(options.productRuntime)))();
      settings = parseMeshSettings(transports);
    } catch (error) {
      fail(message(error));
      return;
    }
    if (!settings.enabled) return;
    let identity;
    try {
      identity = readIdentityState(options.productRuntime.cryptoContext, join(root, 'devices'));
    } catch (error) {
      fail(message(error));
      return;
    }
    if (identity === undefined) {
      report(NO_IDENTITY_FOR_MESH);
      return;
    }
    // One session per device: the peer devices keep one link to this device, and a second
    // endpoint would take it from the first.
    state = 'starting';
    const held = await holdUntilReleased(join(root, 'devices', 'mesh.lock'), () => lost());
    if (held === undefined) {
      fail('another session on this device has the mesh open, and links the devices there');
      return;
    }
    release = held;
    // Still this session's: not closed, and not taken over while it opened.
    const holding = (): boolean => !closed && release === held;
    if (!holding()) {
      letGo();
      return;
    }
    const url = relayUrlOf(transports);
    const onRelayError = (error: Error): void => {
      // Said once: a relay that keeps failing would otherwise repeat itself for the whole session.
      if (relayErrorSaid) return;
      relayErrorSaid = true;
      report(`The device mesh's relay failed; the other ways still work: ${error.message}`);
    };
    try {
      ownRelay =
        options.relay !== undefined
          ? options.relay(onRelayError)
          : url === undefined
            ? undefined
            : new WsMeshRelayClient({ url, onError: onRelayError });
    } catch (error) {
      fail(message(error));
      return;
    }
    const lan = options.lan === false ? undefined : (options.lan ?? {});
    const internet = hasInternet(settings);
    sources = describeSources(settings, lan !== undefined, ownRelay !== undefined);
    let opened: IDeviceMeshEndpoint;
    try {
      const store =
        options.store ??
        createHostCredentialStore({
          root,
          serviceNamespace: options.productRuntime.config.credentials.serviceNamespace,
          notify: () => undefined,
        }).store;
      // The mesh host as a whole opens under one row: its node, LAN listener, relay, DHT and mDNS.
      opened = await startListener(
        SECURE_SURFACES['device-mesh'],
        productSecureMode(options.productRuntime),
        () =>
          (options.open ?? openDeviceMesh)({
            root,
            store,
            cryptoContext: options.productRuntime.cryptoContext,
            credentialServiceNamespace: options.productRuntime.config.credentials.serviceNamespace,
            localPolicy: settings.policy,
            ...(ownRelay !== undefined ? { relay: ownRelay } : {}),
            ...(lan !== undefined ? { lan } : {}),
            ...(internet
              ? {
                  internet: {
                    settings: settings.internet,
                    // Said once: public infrastructure that keeps failing would repeat itself.
                    onError: (error: Error) => {
                      if (internetErrorSaid) return;
                      internetErrorSaid = true;
                      report(
                        `Part of the device mesh beyond the local network failed; the rest still ` +
                          `works: ${error.message}`,
                      );
                    },
                  },
                }
              : {}),
            ...(operatorApprover !== undefined ? { operatorApprover } : {}),
            // A list that could not be saved is taken again from the next peer that has it.
            onError: () => undefined,
          }),
      );
    } catch (error) {
      ownRelay?.close();
      ownRelay = undefined;
      // After exit there is nobody to tell; a takeover was told already.
      if (!holding()) letGo();
      else fail(message(error));
      return;
    }
    endpoint = opened;
    if (!holding()) {
      shut();
      return;
    }
    own = identity.deviceCertificate.deviceId;
    const self = own;
    opened.node.onLink((link) => adopt(link, self));
    // Every kind of refusal the node reports is said, once per device until it links: a peer that
    // keeps trying would otherwise repeat it for the whole session.
    opened.node.onRefusal((refusal) => {
      const { deviceId } = refusal;
      const said = refusalsSaid.get(deviceId) ?? new Set<string>();
      const kind = refusalKind(refusal);
      if (said.has(kind)) return;
      refusalsSaid.set(deviceId, said.add(kind));
      report(
        `${nameOf(deviceId) ?? `device ${deviceId}`} could not be linked: ${describeRefusal(refusal)}`,
      );
    });
    state = 'on';
  };

  return {
    start,
    identityChanged: async () => {
      if (closed || started === undefined) return;
      if (state === 'off') {
        await start(started);
        return;
      }
      if (state !== 'on' || endpoint === undefined) return;
      try {
        await endpoint.refresh();
      } catch (error) {
        report(`The device mesh could not take up the changed device lists: ${message(error)}`);
      }
    },
    bind: (next) => {
      binding = { ...binding, ...next };
    },
    status: () => ({
      state,
      ...(reason !== undefined ? { reason } : {}),
      sources: state === 'on' || state === 'starting' ? sources : [],
      linked: [...links.values()].map(({ link, name }) => ({
        deviceId: link.admission.deviceId,
        ...(name !== undefined ? { name } : {}),
        locality: link.admission.locality,
      })),
    }),
    devices: () =>
      [...links.values()].map(({ link, name }) => ({
        deviceId: link.admission.deviceId,
        ...(name !== undefined ? { name } : {}),
        locality: link.admission.locality,
      })),
    isLinked: (deviceId) => links.has(deviceId),
    ownDeviceId: () => own,
    send: async (deviceId, text, sendOptions) => {
      const link = linkOf(deviceId);
      if (link === undefined)
        return { id: '', sequence: 0, state: 'refused', reason: notLinked(deviceId) };
      return messaging.send(link, text, sendOptions);
    },
    sendFile: async (deviceId, file) => {
      const link = linkOf(deviceId);
      return link === undefined
        ? { state: 'refused', reason: notLinked(deviceId) }
        : sendFileToDevice(link, file);
    },
    handoff: async (deviceId, handoffOptions) => {
      const link = linkOf(deviceId);
      if (link === undefined) throw new Error(notLinked(deviceId));
      return handoffToDevice(link, handoffOptions);
    },
    close: () => {
      closed = true;
      shut();
      state = 'off';
      reason = undefined;
    },
  };
}
