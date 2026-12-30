import type { IFileFrameChannel } from '@robota-sdk/agent-interface/session-mobility';

/** `channel`, with `first` delivered again to whoever subscribes first. */
export function replayingFirst(channel: IFileFrameChannel, first: string): IFileFrameChannel {
  let pending: string | undefined = first;
  return {
    send: (frame) => channel.send(frame),
    onFrame: (handler) => {
      const stop = channel.onFrame(handler);
      const replay = pending;
      pending = undefined;
      if (replay === undefined) return stop;
      let subscribed = true;
      queueMicrotask(() => {
        if (subscribed) handler(replay);
      });
      return () => {
        subscribed = false;
        stop();
      };
    },
    onClose: (handler) => channel.onClose(handler),
    close: () => channel.close(),
  };
}
