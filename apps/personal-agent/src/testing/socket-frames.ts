/**
 * What a test's WebSocket receives, and waits for one frame of it. A wait follows the `message` that
 * brings the frame, and a connection that ends first fails it at once.
 */
import type WebSocket from 'ws';

export interface ISocketFrames<TFrame> {
  readonly frames: readonly TFrame[];
  /** The first frame that matches from index `from` on, received already or still to come. */
  next<TMatch extends TFrame>(
    what: string,
    match: (frame: TFrame) => frame is TMatch,
    from?: number,
  ): Promise<TMatch>;
}

/** Follows the socket from now on; `read` leaves out what is no frame by answering `undefined`. */
export function followFrames<TFrame>(
  socket: WebSocket,
  read: (message: unknown) => TFrame | undefined,
): ISocketFrames<TFrame> {
  const frames: TFrame[] = [];
  /** Each looks for its own frame, and is dropped once it has it or cannot get it any more. */
  const looks = new Set<() => void>();
  const lookAgain = (): void => looks.forEach((look) => look());
  let ended: string | undefined;
  socket.on('message', (data) => {
    const frame = read(JSON.parse(String(data)));
    if (frame === undefined) return;
    frames.push(frame);
    lookAgain();
  });
  const end = (reason: string): void => {
    ended ??= reason;
    lookAgain();
  };
  socket.on('error', (error) => end(error.message));
  socket.on('close', (code) => end(`closed with ${code}`));
  return {
    frames,
    next(what, match, from = 0) {
      return new Promise((resolve, reject) => {
        const look = (): void => {
          const frame = frames.slice(from).find(match);
          if (frame === undefined && ended === undefined) return;
          looks.delete(look);
          if (frame !== undefined) resolve(frame);
          else reject(new Error(`The connection ended before ${what} came: ${ended}`));
        };
        looks.add(look);
        look();
      });
    },
  };
}
