/**
 * One WebRTC connection between two of one user's devices, in either role, admitted by the device
 * handshake.
 *
 * The handshake is bound to the negotiated channel on both roles the same way: the remote fingerprint
 * is read from the certificate the DTLS layer verified, never from SDP text, and the remote
 * description must advertise exactly one fingerprint and only one is taken per link, so the certificate
 * the DTLS layer checks and the value the binding names are one and the same.
 *
 * Until admission the channel carries only handshake frames. Anything that is not one — or anything
 * after the peer's proof but before this side's verdict, beyond a small bound — is held or refused,
 * never delivered, and every refusal closes the connection. Only an admitted link delivers messages.
 *
 * Files travel on data channels of their own, one per transfer, opened by the sending side once the
 * link is admitted, so a transfer never shares a channel with messages. A file channel that arrives
 * before admission, or beyond a small number at once, is closed unread.
 *
 * A link has the backpressure budgets of a session's connection and ends when its peer has spent one,
 * as a peer that stops reading would otherwise make this side hold messages without bound. It judges
 * them itself, not through `createOutboundDelivery`: that boundary carries a session's messages and
 * nothing else, and a link already has one end that is told once and why.
 */
import {
  extractDtlsFingerprint,
  extractDtlsFingerprintAttribute,
} from '@robota-sdk/agent-remote-pairing';

import { createPendingStallClock, spentBudget } from '../outbound-delivery.js';
import { whenRemoteCertificateVerified } from './negotiated-certificate.js';
import { MAX_MESH_MESSAGE_CHARS, decodeMeshMessageFrame } from './mesh-signal.js';

import type {
  IDeviceHandshakeController,
  IDeviceHandshakeResult,
} from '@robota-sdk/agent-remote-pairing';
import type { IRtcPeerDiagnostics, RtcChannel, RtcPeer } from './rtc-peer.js';

/** The offerer creates the data channel and the offer; the answerer answers it. */
export type TMeshLinkRole = 'offerer' | 'answerer';

/**
 * Why a link ended. `closed` is an orderly close by either side after or before admission; `stalled`
 * is a peer that stopped reading what this side sent.
 */
export type TMeshLinkEnd =
  'closed' | 'signaling' | 'channel-binding' | 'handshake' | 'protocol' | 'timeout' | 'stalled';

/** How far a link got before it ended. */
export type TMeshLinkStage =
  'signaling' | 'connecting' | 'awaiting-channel' | 'handshake' | 'confirming' | 'admitted';

/**
 * Why a link ended, with what the connection under it went through, so a refusal says more than
 * "closed". `cause` is the underlying error when there was one (e.g. the device handshake refusal).
 */
export class MeshLinkEndedError extends Error {
  readonly end: TMeshLinkEnd;
  readonly stage: TMeshLinkStage;
  readonly role: TMeshLinkRole;
  readonly peer?: IRtcPeerDiagnostics;
  /** Why the data channel closed, when it had. */
  readonly channelClose?: string;
  override readonly cause?: unknown;

  constructor(details: {
    readonly end: TMeshLinkEnd;
    readonly stage: TMeshLinkStage;
    readonly role: TMeshLinkRole;
    readonly detail?: string;
    readonly peer?: IRtcPeerDiagnostics;
    readonly channelClose?: string;
    readonly cause?: unknown;
  }) {
    const parts = [`mesh link ended (${details.end}) during ${details.stage} as ${details.role}`];
    if (details.detail !== undefined) parts.push(details.detail);
    if (details.cause !== undefined) {
      parts.push(details.cause instanceof Error ? details.cause.message : String(details.cause));
    }
    const peer = details.peer;
    if (peer !== undefined) {
      // A connection still up was not closed by anyone: the link ended on it.
      const down = peer.state === 'closed' || peer.state === 'failed';
      const closedBy = peer.closedBy ?? (down ? 'the peer or the network' : undefined);
      parts.push(
        `connection ${peer.state} [${peer.history.join(' > ')}], ice ${peer.ice ?? '?'}${
          peer.pathFound ? ' (a path was found)' : ''
        }, gathering ${peer.gathering ?? '?'}, candidates ${peer.localCandidates} sent / ${peer.remoteCandidates} applied${
          closedBy !== undefined ? `, closed by ${closedBy}` : ''
        }${peer.handlerError !== undefined ? ` (${peer.handlerError})` : ''}`,
      );
    }
    if (details.channelClose !== undefined) parts.push(`channel ${details.channelClose}`);
    super(parts.join('; '));
    this.name = 'MeshLinkEndedError';
    this.end = details.end;
    this.stage = details.stage;
    this.role = details.role;
    if (peer !== undefined) this.peer = peer;
    if (details.channelClose !== undefined) this.channelClose = details.channelClose;
    if (details.cause !== undefined) this.cause = details.cause;
  }
}

export type TMeshLinkSignal =
  | { readonly kind: 'offer' | 'answer'; readonly sdp: string }
  | {
      readonly kind: 'ice';
      readonly candidate: { candidate: string; sdpMid?: string; sdpMLineIndex?: number };
    };

/** The DTLS fingerprints of one admitted connection, as each side sees them. */
export interface IMeshChannelBinding {
  readonly localFingerprint: string;
  /** Of the certificate the DTLS layer verified. */
  readonly remoteFingerprint: string;
}

export interface IMeshHandshakeBinding {
  readonly localFingerprint: string;
  /** Of the certificate the DTLS layer verified. */
  readonly remoteFingerprint: string;
  readonly send: (frame: unknown) => void;
}

export interface IMeshPeerLinkOptions {
  readonly role: TMeshLinkRole;
  /**
   * A new peer connection; each one has a DTLS certificate of its own. A failure ends the link as a
   * signaling failure with it as the cause.
   */
  readonly createPeer: () => RtcPeer | Promise<RtcPeer>;
  readonly sendSignal: (signal: TMeshLinkSignal) => void;
  /** Start this side of the device handshake over the bound channel. */
  readonly startHandshake: (binding: IMeshHandshakeBinding) => IDeviceHandshakeController;
  /** From creation to admission. */
  readonly connectTimeoutMs: number;
  readonly onAdmitted: (result: IDeviceHandshakeResult) => void;
  /**
   * Whether this side takes the peer the handshake admitted, checked before this side says so to the
   * peer (e.g. the device the pair's inbox belongs to). Refusing ends the link as a handshake refusal.
   */
  readonly accepts?: (result: IDeviceHandshakeResult) => boolean;
  /** Called once, whatever ended the link, with why. */
  readonly onEnded: (end: TMeshLinkEnd, error: MeshLinkEndedError) => void;
}

/** Frames held before the handshake exists, or between the peer's proof and this side's verdict. */
const MAX_HELD_FRAMES = 16;
/** ICE candidates per direction; a connection gathers a handful, and the relay supplies the peer's. */
const MAX_CANDIDATES = 64;
const DATA_CHANNEL_LABEL = 'agent-mesh';
/** The label of a channel that carries one file transfer. */
const FILE_CHANNEL_LABEL = 'agent-file';
/** File channels open at once on one link. */
const MAX_FILE_CHANNELS = 4;
/** From opening a file channel to its being open. */
const FILE_CHANNEL_OPEN_MS = 10_000;
/** Time for a channel close to leave before the connection under it is closed. */
const PEER_CLOSE_GRACE_MS = 250;

/**
 * `confirming`: this side admitted the peer and said so; the link is admitted once the peer says the
 * same, so a side the peer refused never believes it is connected.
 */
type TState = 'connecting' | 'confirming' | 'admitted' | 'ended';

/** Sent once this side's handshake admitted the peer; nothing else precedes a message. */
const ADMITTED_FRAME = JSON.stringify({ t: 'mesh-admitted' });

export class MeshPeerLink {
  private state: TState = 'connecting';
  private peer?: RtcPeer;
  private channel?: RtcChannel;
  private localFingerprint?: string;
  private remoteFingerprint?: string;
  private tookRemoteDescription = false;
  private creatingPeer = false;
  /** Local candidates wait for the description: they can be gathered before it is sent. */
  private sentDescription = false;
  private readonly localCandidates: Extract<TMeshLinkSignal, { kind: 'ice' }>[] = [];
  private remoteCandidates = 0;
  private handshake?: IDeviceHandshakeController;
  private fedProof = false;
  private readonly held: string[] = [];
  private readonly handlers = new Set<(body: string) => void>();
  private readonly endHandlers = new Set<(end: TMeshLinkEnd) => void>();
  private readonly fileChannels = new Set<RtcChannel>();
  private readonly fileHandlers = new Set<(channel: RtcChannel) => void>();
  private signalChain: Promise<void> = Promise.resolve();
  private stopAwaitingCertificate?: () => void;
  private readonly timer: ReturnType<typeof setTimeout>;
  private admissionResult?: IDeviceHandshakeResult;
  private readonly stallClock = createPendingStallClock();
  private endError?: MeshLinkEndedError;

  public constructor(private readonly options: IMeshPeerLinkOptions) {
    this.timer = setTimeout(() => this.end('timeout'), options.connectTimeoutMs);
  }

  public get role(): TMeshLinkRole {
    return this.options.role;
  }

  public get admitted(): boolean {
    return this.state === 'admitted';
  }

  public get ended(): boolean {
    return this.isEnded();
  }

  /** Why the link ended, once it has. */
  public get closeCause(): MeshLinkEndedError | undefined {
    return this.endError;
  }

  /** A method, not a narrowed field read: the state changes across every `await`. */
  private isEnded(): boolean {
    return this.state === 'ended';
  }

  /** The admission, once admitted. */
  public get admission(): IDeviceHandshakeResult | undefined {
    return this.state === 'admitted' ? this.admissionResult : undefined;
  }

  /**
   * The DTLS fingerprints the handshake was bound to — this side's, and the one the DTLS layer
   * verified for the peer — once admitted. Anything bound to this connection binds to these.
   */
  public get channelBinding(): IMeshChannelBinding | undefined {
    if (this.state !== 'admitted') return undefined;
    if (this.localFingerprint === undefined || this.remoteFingerprint === undefined)
      return undefined;
    return { localFingerprint: this.localFingerprint, remoteFingerprint: this.remoteFingerprint };
  }

  /** Offerer: create the data channel and send the offer. */
  public async offer(): Promise<void> {
    if (this.options.role !== 'offerer' || this.creatingPeer || this.isEnded()) return;
    this.creatingPeer = true;
    try {
      const peer = await this.createPeer();
      if (peer === undefined) return;
      this.adoptChannel(peer.createDataChannel(DATA_CHANNEL_LABEL));
      const sdp = await peer.createOffer();
      if (this.isEnded()) return;
      this.localFingerprint = extractDtlsFingerprint(sdp);
      this.sendDescription({ kind: 'offer', sdp });
    } catch (error) {
      this.end('signaling', error);
    }
  }

  /** A remote description or ICE candidate from the peer, applied in arrival order. */
  public onSignal(signal: TMeshLinkSignal): void {
    if (this.isEnded()) return;
    this.signalChain = this.signalChain
      .then(() => this.applySignal(signal))
      .catch((error: unknown) => this.end('signaling', error));
  }

  private async applySignal(signal: TMeshLinkSignal): Promise<void> {
    if (this.isEnded()) return;
    if (signal.kind === 'ice') {
      // Candidates only after the one remote description; earlier ones have nothing to apply to.
      if (!this.tookRemoteDescription || !this.peer) return;
      if (++this.remoteCandidates > MAX_CANDIDATES) return;
      this.peer.addRemoteCandidate({
        candidate: signal.candidate.candidate,
        mid: signal.candidate.sdpMid ?? String(signal.candidate.sdpMLineIndex ?? 0),
      });
      return;
    }
    const expected = this.options.role === 'offerer' ? 'answer' : 'offer';
    // One remote description per link: the one fingerprint checked is the one the binding names.
    if (signal.kind !== expected || this.tookRemoteDescription) return;
    this.tookRemoteDescription = true;
    let algorithm: string;
    try {
      algorithm = extractDtlsFingerprintAttribute(signal.sdp).algorithm;
    } catch (error) {
      this.end('channel-binding', error);
      return;
    }
    if (this.options.role === 'offerer') {
      const peer = this.peer;
      if (!peer) return;
      peer.acceptAnswer(signal.sdp);
      this.awaitCertificate(peer, algorithm);
      return;
    }
    const peer = await this.createPeer();
    if (peer === undefined) return;
    const sdp = await peer.acceptOffer(signal.sdp);
    if (this.isEnded()) return;
    this.localFingerprint = extractDtlsFingerprint(sdp);
    this.sendDescription({ kind: 'answer', sdp });
    this.awaitCertificate(peer, algorithm);
  }

  /** The link's connection; `undefined` when the link ended while it was being created. */
  private async createPeer(): Promise<RtcPeer | undefined> {
    const peer = await this.options.createPeer();
    if (this.isEnded()) {
      peer.close();
      return undefined;
    }
    this.peer = peer;
    peer.onLocalCandidate((candidate) => {
      if (this.isEnded()) return;
      const signal: Extract<TMeshLinkSignal, { kind: 'ice' }> = {
        kind: 'ice',
        candidate: { candidate: candidate.candidate, sdpMid: candidate.mid },
      };
      if (this.sentDescription) this.options.sendSignal(signal);
      else if (this.localCandidates.length < MAX_CANDIDATES) this.localCandidates.push(signal);
    });
    peer.onStateChange((state) => {
      if (state === 'failed' || state === 'closed')
        this.end('closed', undefined, `connection ${state}`);
    });
    peer.onDataChannel((channel) => this.incomingChannel(channel));
    return peer;
  }

  /**
   * A channel the peer opened. The answerer's first one is the link's own; after admission a file
   * channel goes to whoever takes files; anything else is not ours to read.
   */
  private incomingChannel(channel: RtcChannel): void {
    if (this.options.role === 'answerer' && this.channel === undefined && !this.isEnded()) {
      this.adoptChannel(channel);
      return;
    }
    if (
      this.state !== 'admitted' ||
      channel.label !== FILE_CHANNEL_LABEL ||
      this.fileHandlers.size === 0 ||
      this.fileChannels.size >= MAX_FILE_CHANNELS
    ) {
      channel.close();
      return;
    }
    this.trackFileChannel(channel);
    for (const handler of this.fileHandlers) handler(channel);
  }

  private trackFileChannel(channel: RtcChannel): void {
    this.fileChannels.add(channel);
    channel.onStateChange((state) => {
      if (state === 'closed') this.fileChannels.delete(channel);
    });
  }

  /** Open a channel for one file transfer. Only an admitted link opens one. */
  public openFileChannel(): Promise<RtcChannel> {
    const peer = this.peer;
    if (this.state !== 'admitted' || peer === undefined) {
      return Promise.reject(new Error('mesh link is not admitted'));
    }
    if (this.fileChannels.size >= MAX_FILE_CHANNELS) {
      return Promise.reject(new Error('too many file transfers are open on this link'));
    }
    const channel = peer.createDataChannel(FILE_CHANNEL_LABEL);
    this.trackFileChannel(channel);
    return new Promise<RtcChannel>((resolve, reject) => {
      if (channel.readyState === 'open') {
        resolve(channel);
        return;
      }
      const timer = setTimeout(() => {
        stop();
        channel.close();
        reject(new Error('the file channel did not open'));
      }, FILE_CHANNEL_OPEN_MS);
      const stop = channel.onStateChange((state) => {
        if (state === 'connecting') return;
        clearTimeout(timer);
        stop();
        if (state === 'open') resolve(channel);
        else reject(new Error('the file channel closed before it opened'));
      });
    });
  }

  /** File channels the admitted peer opens. Returns an unsubscribe. */
  public onFileChannel(handler: (channel: RtcChannel) => void): () => void {
    this.fileHandlers.add(handler);
    return () => this.fileHandlers.delete(handler);
  }

  private sendDescription(signal: Extract<TMeshLinkSignal, { kind: 'offer' | 'answer' }>): void {
    this.options.sendSignal(signal);
    this.sentDescription = true;
    for (const candidate of this.localCandidates.splice(0)) this.options.sendSignal(candidate);
  }

  private awaitCertificate(peer: RtcPeer, algorithm: string): void {
    this.stopAwaitingCertificate = whenRemoteCertificateVerified(
      peer,
      algorithm,
      (fingerprint) => {
        if (this.isEnded()) return;
        this.remoteFingerprint = fingerprint;
        this.maybeStartHandshake();
      },
      (reason) => this.end('channel-binding', new Error(reason)),
    );
  }

  private adoptChannel(channel: RtcChannel): void {
    this.channel = channel;
    // Subscribe at once: the implementation does not buffer a frame that arrives before a listener.
    channel.onMessage((text) => this.inbound(text));
    channel.onStateChange((state) => {
      if (state === 'open') this.maybeStartHandshake();
      else if (state === 'closed') this.end('closed', undefined, 'data channel closed');
    });
    if (channel.readyState === 'open') this.maybeStartHandshake();
  }

  private maybeStartHandshake(): void {
    const channel = this.channel;
    if (this.state !== 'connecting' || this.handshake !== undefined || channel === undefined)
      return;
    if (this.localFingerprint === undefined || this.remoteFingerprint === undefined) return;
    if (channel.readyState !== 'open') return;
    let controller: IDeviceHandshakeController;
    try {
      controller = this.options.startHandshake({
        localFingerprint: this.localFingerprint,
        remoteFingerprint: this.remoteFingerprint,
        send: (frame) => this.write(JSON.stringify(frame)),
      });
    } catch (error) {
      this.end('handshake', error);
      return;
    }
    this.handshake = controller;
    controller.result.then(
      (result) => this.confirm(result),
      (error: unknown) => this.end('handshake', error),
    );
    const early = this.held.splice(0);
    for (const frame of early) this.feed(frame);
  }

  private inbound(text: string): void {
    if (this.isEnded()) return;
    if (this.state === 'admitted') {
      this.deliver(text);
      return;
    }
    if (this.state === 'confirming') {
      this.confirmed(text);
      return;
    }
    if (this.handshake === undefined) {
      this.hold(text);
      return;
    }
    this.feed(text);
  }

  private hold(text: string): void {
    if (this.held.length >= MAX_HELD_FRAMES) {
      this.end('protocol');
      return;
    }
    this.held.push(text);
  }

  /** Pre-admission: the peer's handshake frames go to the handshake; what follows its proof waits. */
  private feed(text: string): void {
    if (this.fedProof) {
      this.hold(text);
      return;
    }
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      frame = text; // the handshake refuses it as malformed, and the link ends
    }
    if (
      typeof frame === 'object' &&
      frame !== null &&
      (frame as { t?: unknown }).t === 'dh-prove'
    ) {
      this.fedProof = true;
    }
    this.handshake?.onFrame(frame);
  }

  private confirm(result: IDeviceHandshakeResult): void {
    if (this.state !== 'connecting') return;
    if (this.options.accepts !== undefined && !this.options.accepts(result)) {
      this.end('handshake', new Error('the admitted device is not the one this link is for'));
      return;
    }
    this.state = 'confirming';
    this.admissionResult = result;
    this.write(ADMITTED_FRAME);
    const held = this.held.splice(0);
    for (const frame of held) this.inbound(frame);
  }

  /** The peer's first frame after its own verdict must say it admitted this side. */
  private confirmed(text: string): void {
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      frame = undefined;
    }
    const result = this.admissionResult;
    if (
      result === undefined ||
      typeof frame !== 'object' ||
      frame === null ||
      (frame as { t?: unknown }).t !== 'mesh-admitted'
    ) {
      this.end('protocol');
      return;
    }
    clearTimeout(this.timer);
    this.state = 'admitted';
    this.options.onAdmitted(result);
  }

  private deliver(text: string): void {
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      frame = undefined;
    }
    const message = decodeMeshMessageFrame(frame);
    if (message === undefined) {
      this.end('protocol');
      return;
    }
    for (const handler of this.handlers) handler(message.body);
  }

  private write(text: string): void {
    const spent = spentBudget(this.channel?.bufferedAmount, this.stallClock);
    if (spent !== undefined) {
      this.end('stalled', spent);
      return;
    }
    try {
      this.channel?.send(text);
    } catch (error) {
      this.end('closed', error);
    }
  }

  /**
   * Send one message. Only an admitted link sends. A message that cannot go out, because the channel
   * is closed or the peer has stopped reading, ends the link.
   */
  public send(body: string): void {
    if (this.state !== 'admitted') throw new Error('mesh link is not admitted');
    if (body.length > MAX_MESH_MESSAGE_CHARS) {
      throw new Error(`mesh message exceeds ${MAX_MESH_MESSAGE_CHARS} characters`);
    }
    this.write(JSON.stringify({ t: 'mesh-msg', body }));
  }

  /** Messages from the admitted peer. Returns an unsubscribe. */
  public onMessage(handler: (body: string) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  /** Fires once when the link ends, for whatever reason. Returns an unsubscribe. */
  public onEnd(handler: (end: TMeshLinkEnd) => void): () => void {
    this.endHandlers.add(handler);
    return () => this.endHandlers.delete(handler);
  }

  public close(): void {
    this.end('closed', undefined, 'closed by this side');
  }

  /** How far the link got. */
  public get stage(): TMeshLinkStage {
    if (this.state === 'admitted' || this.state === 'confirming') return this.state;
    if (this.handshake !== undefined) return 'handshake';
    if (this.remoteFingerprint !== undefined) return 'awaiting-channel';
    if (this.tookRemoteDescription) return 'connecting';
    return 'signaling';
  }

  private end(end: TMeshLinkEnd, cause?: unknown, detail?: string): void {
    if (this.isEnded()) return;
    // Read before anything below closes the channel and the connection.
    const error = new MeshLinkEndedError({
      end,
      stage: this.stage,
      role: this.options.role,
      ...(detail !== undefined ? { detail } : {}),
      ...(this.peer !== undefined ? { peer: this.peer.diagnostics() } : {}),
      ...(this.channel?.closeCause !== undefined ? { channelClose: this.channel.closeCause } : {}),
      ...(cause !== undefined ? { cause } : {}),
    });
    this.state = 'ended';
    this.endError = error;
    clearTimeout(this.timer);
    this.stopAwaitingCertificate?.();
    this.held.length = 0;
    // A frame the handshake cannot decode settles it now, so its timer does not outlive the link.
    this.handshake?.onFrame(undefined);
    this.channel?.close();
    for (const channel of this.fileChannels) channel.close();
    this.fileChannels.clear();
    this.fileHandlers.clear();
    const peer = this.peer;
    // The channel's close goes out first, so the peer learns of it rather than waiting out a timeout.
    if (peer) setTimeout(() => peer.close(), PEER_CLOSE_GRACE_MS).unref?.();
    this.options.onEnded(end, error);
    for (const handler of this.endHandlers) handler(end);
    this.endHandlers.clear();
    this.handlers.clear();
  }
}
