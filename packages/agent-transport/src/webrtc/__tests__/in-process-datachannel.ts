/**
 * The `node-datachannel` surface without the machine's networks: connections that meet inside this
 * process, for cases that decide what a node does with a connection, and the real module bound to
 * loopback, for cases that need its DTLS, ICE or TURN.
 */
import { randomBytes } from 'node:crypto';

import {
  loadDataChannel,
  type IDataChannelModule,
  type INdcConfig,
  type INdcDataChannel,
  type INdcPeerConnection,
} from '../datachannel-loader.js';

/** The binding calls back from its own threads, so never within the call that caused it. */
const later = (run: () => void): void => void setImmediate(run);

interface IChannelEnd {
  readonly channel: INdcDataChannel;
  /** The other end, while the channel is open. */
  far?: IChannelEnd;
  onOpen?: () => void;
  onClosed?: () => void;
  onMessage?: (message: string) => void;
}

function channelEnd(label: string): IChannelEnd {
  const self: IChannelEnd = {
    channel: {
      close: () => {
        const { far } = self;
        if (far === undefined) return;
        for (const end of [self, far]) {
          end.far = undefined;
          later(() => end.onClosed?.());
        }
      },
      sendMessage: (message) => {
        const { far } = self;
        if (far === undefined) throw new Error('DataChannel is closed');
        later(() => far.onMessage?.(message));
        return true;
      },
      isOpen: () => self.far !== undefined,
      bufferedAmount: () => 0,
      getLabel: () => label,
      onOpen: (callback) => (self.onOpen = callback),
      onClosed: (callback) => (self.onClosed = callback),
      onError: () => undefined,
      onMessage: (callback) => (self.onMessage = callback),
    },
  };
  return self;
}

interface IConnectionEnd {
  readonly fingerprint: string;
  readonly channels: IChannelEnd[];
  state: string;
  /** Whose description this end took. */
  far?: IConnectionEnd;
  onDescription?: (sdp: string, type: string) => void;
  onCandidate?: (candidate: string, mid: string) => void;
  onState?: (state: string) => void;
  onChannel?: (channel: INdcDataChannel) => void;
}

/** By fingerprint: it is all an end's description names. */
const ends = new Map<string, IConnectionEnd>();

function enter(end: IConnectionEnd, state: string): void {
  end.state = state;
  later(() => end.onState?.(state));
}

/** Both ends are connected, and each channel `opener` created reaches the other end. */
function connect(opener: IConnectionEnd, other: IConnectionEnd): void {
  for (const end of [opener, other]) enter(end, 'connected');
  for (const near of opener.channels) {
    const far = channelEnd(near.channel.getLabel!());
    other.channels.push(far);
    near.far = far;
    far.far = near;
    later(() => other.onChannel?.(far.channel));
    for (const end of [near, far]) later(() => end.onOpen?.());
  }
}

/**
 * Two connections meet once each took the other's description and either took a candidate, so a
 * relay that drops the candidates keeps them apart, as a network without a path does.
 */
export const inProcessDataChannel: IDataChannelModule = {
  PeerConnection: function (): INdcPeerConnection {
    const fingerprint = randomBytes(32).toString('hex').toUpperCase().match(/../g)!.join(':');
    const self: IConnectionEnd = { fingerprint, channels: [], state: 'new' };
    ends.set(fingerprint, self);
    return {
      close: () => {
        ends.delete(fingerprint);
        for (const end of self.channels) end.channel.close();
      },
      setLocalDescription: (type = 'offer') => {
        later(() => self.onDescription?.(`v=0\r\na=fingerprint:sha-256 ${fingerprint}\r\n`, type));
        later(() => self.onCandidate?.('candidate:1 1 UDP 1 127.0.0.1 9 typ host', '0'));
      },
      setRemoteDescription: (sdp) => {
        self.far = ends.get(/^a=fingerprint:sha-256 (\S+)/m.exec(sdp)?.[1] ?? '');
        if (self.far === undefined) throw new Error('not the description of an open connection');
        enter(self, 'connecting');
      },
      localDescription: () => null,
      remoteFingerprint: () => ({ value: self.far?.fingerprint ?? '', algorithm: 'sha-256' }),
      addRemoteCandidate: () => {
        const { far } = self;
        if (self.state !== 'connecting' || far?.far !== self) return;
        if (self.channels.length > 0) connect(self, far);
        else connect(far, self);
      },
      createDataChannel: (label) => {
        const end = channelEnd(label);
        self.channels.push(end);
        return end.channel;
      },
      state: () => self.state,
      iceState: () => (self.state === 'connected' ? 'connected' : 'checking'),
      onLocalDescription: (callback) => (self.onDescription = callback),
      onLocalCandidate: (callback) => (self.onCandidate = callback),
      onStateChange: (callback) => (self.onState = callback),
      onDataChannel: (callback) => (self.onChannel = callback),
    };
  } as unknown as IDataChannelModule['PeerConnection'],
};

/** The real module over loopback alone, whatever networks this machine is on. */
export function loopbackDataChannel(): IDataChannelModule {
  const { PeerConnection } = loadDataChannel();
  return {
    PeerConnection: class extends PeerConnection {
      public constructor(name: string, config: INdcConfig) {
        const bound = { ...config, bindAddress: '127.0.0.1' };
        super(name, bound);
      }
    },
  };
}
