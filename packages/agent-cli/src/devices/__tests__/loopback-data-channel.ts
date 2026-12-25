import { loadDataChannel, type IDataChannelModule } from '@robota-sdk/agent-transport/webrtc';

/** Real WebRTC over loopback alone, whatever networks this machine is on. */
export function loopbackDataChannel(): IDataChannelModule {
  const { PeerConnection } = loadDataChannel();
  return {
    PeerConnection: class extends PeerConnection {
      public constructor(...[name, config]: ConstructorParameters<typeof PeerConnection>) {
        const bound = { ...config, bindAddress: '127.0.0.1' };
        super(name, bound);
      }
    },
  };
}
