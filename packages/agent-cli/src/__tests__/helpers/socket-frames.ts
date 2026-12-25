import type { WebSocket } from 'ws';

export interface ISocketFrame {
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface ISocketFrames {
  /** Every frame received so far, in order. */
  readonly received: readonly ISocketFrame[];
  /** The first frame that matches, received already or still to come; rejects when the socket closes without one. */
  first(matches: (frame: ISocketFrame) => boolean): Promise<ISocketFrame>;
}

/** Follows the JSON frames of a client socket from the moment it is made, so none can be missed. */
export function followFrames(socket: WebSocket): ISocketFrames {
  const received: ISocketFrame[] = [];
  socket.on('message', (data) => {
    received.push(JSON.parse(String(data)) as ISocketFrame);
  });
  const closed = new Promise<never>((_resolve, reject) => {
    socket.once('close', (code) => {
      const types = received.map((frame) => frame.type).join(', ');
      reject(new Error(`socket closed (${code}) without the frame; it received: ${types}`));
    });
  });
  // Rejects for the waits below; a socket may also close with nobody waiting.
  closed.catch(() => undefined);
  const arrival = (matches: (frame: ISocketFrame) => boolean): Promise<ISocketFrame> =>
    new Promise((resolve) => {
      const look = (): void => {
        const found = received.find(matches);
        if (found === undefined) return;
        socket.off('message', look);
        resolve(found);
      };
      socket.on('message', look);
      look();
    });
  return { received, first: (matches) => Promise.race([arrival(matches), closed]) };
}
