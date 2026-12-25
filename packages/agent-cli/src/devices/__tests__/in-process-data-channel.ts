/**
 * A stand-in for the `node-datachannel` module that connects peers inside this process: an offer and
 * its answer link the two connections that made them, and every frame crosses in the order it was
 * sent, a close after the frames before it. No socket, ICE or DTLS is involved, so a test that is not
 * about WebRTC itself does not depend on the machine's network. Each connection has a fingerprint of
 * its own, so whatever is bound to the fingerprints is bound to these two ends.
 */
import { randomBytes } from 'node:crypto';

import type { IDataChannelModule } from '@robota-sdk/agent-transport/webrtc';

type TConnection = InstanceType<IDataChannelModule['PeerConnection']>;
type TChannel = ReturnType<TConnection['createDataChannel']>;

const FINGERPRINT = /a=fingerprint:sha-256 ([0-9A-F:]+)/;

class Channel implements TChannel {
  public peer?: Channel;
  private open = false;
  private closed = false;
  private opened?: () => void;
  private ended?: () => void;
  private received?: (message: string) => void;

  public constructor(private readonly label: string) {}

  public link(peer: Channel): void {
    this.peer = peer;
    this.open = true;
    this.opened?.();
  }

  public isOpen = (): boolean => this.open;
  public bufferedAmount = (): number => 0;
  public getLabel = (): string => this.label;
  public onOpen = (callback: () => void): void => void (this.opened = callback);
  public onClosed = (callback: () => void): void => void (this.ended = callback);
  public onError = (): void => {};
  public onMessage = (callback: (message: string) => void): void => void (this.received = callback);

  public sendMessage = (message: string): boolean => {
    const peer = this.peer;
    if (!this.open || peer === undefined) return false;
    queueMicrotask(() => peer.received?.(message));
    return true;
  };

  public close = (): void => {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    queueMicrotask(() => this.ended?.());
    const peer = this.peer;
    if (peer !== undefined) queueMicrotask(() => peer.close());
  };
}

export function inProcessDataChannels(): () => IDataChannelModule {
  const connections = new Map<string, Connection>();

  class Connection implements TConnection {
    private readonly fingerprint = randomBytes(32)
      .toString('hex')
      .toUpperCase()
      .match(/../g)!
      .join(':');
    private remote?: Connection;
    private status = 'new';
    private readonly channels: Channel[] = [];
    private described?: (sdp: string, type: string) => void;
    private changed?: (state: string) => void;
    private offered?: (channel: TChannel) => void;

    public constructor() {
      connections.set(this.fingerprint, this);
    }

    private sdp(): string {
      return `v=0\r\na=fingerprint:sha-256 ${this.fingerprint}\r\n`;
    }

    public setLocalDescription(type: 'offer' | 'answer' = 'offer'): void {
      queueMicrotask(() => this.described?.(this.sdp(), type));
    }

    public setRemoteDescription(sdp: string, type: 'offer' | 'answer'): void {
      this.remote = connections.get(FINGERPRINT.exec(sdp)?.[1] ?? '');
      // The answer completes the exchange; the offerer then connects both ends.
      if (type === 'answer') queueMicrotask(() => this.connect());
    }

    private connect(): void {
      const remote = this.remote;
      if (remote === undefined || this.status === 'closed' || remote.status === 'closed') return;
      for (const end of [this, remote]) {
        end.status = 'connected';
        end.changed?.('connected');
      }
      for (const channel of this.channels) this.pair(channel, remote);
    }

    private pair(channel: Channel, remote: Connection): void {
      const paired = new Channel(channel.getLabel());
      remote.channels.push(paired);
      paired.link(channel);
      remote.offered?.(paired);
      channel.link(paired);
    }

    public createDataChannel(label: string): TChannel {
      const channel = new Channel(label);
      this.channels.push(channel);
      // Opened on a connection that is already up: linked once its owner has it.
      const remote = this.status === 'connected' ? this.remote : undefined;
      if (remote !== undefined) queueMicrotask(() => this.pair(channel, remote));
      return channel;
    }

    public close(): void {
      this.status = 'closed';
      for (const channel of this.channels) channel.close();
    }

    public remoteFingerprint(): { value: string; algorithm: string } {
      return { value: this.remote?.fingerprint ?? '', algorithm: 'sha-256' };
    }

    public localDescription(): { type: string; sdp: string } {
      return { type: 'offer', sdp: this.sdp() };
    }

    public state(): string {
      return this.status;
    }

    public addRemoteCandidate(): void {}
    public onLocalCandidate(): void {}
    public onLocalDescription(callback: (sdp: string, type: string) => void): void {
      this.described = callback;
    }
    public onStateChange(callback: (state: string) => void): void {
      this.changed = callback;
    }
    public onDataChannel(callback: (channel: TChannel) => void): void {
      this.offered = callback;
    }
  }

  const module: IDataChannelModule = { PeerConnection: Connection };
  return () => module;
}
