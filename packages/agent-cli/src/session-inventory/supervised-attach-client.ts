/**
 * The attaching terminal's end of the session protocol over a supervised session's control socket:
 * newline-delimited JSON frames, decoded with the same runtime decoders every client uses.
 */

import { decodeFrame, decodeServerMessage } from '@robota-sdk/agent-transport';


import { openSupervisedAttachSocket, type IControlChannel, type ISupervisedControlDeadline } from '@robota-sdk/agent-local-host';
import type { TServerMessage } from '@robota-sdk/agent-transport';
import type { IAttachedSessionConnection } from '@robota-sdk/agent-ui-terminal';

/**
 * Largest single frame accepted from the session. A conversation snapshot is one frame, so this is
 * generous; it exists so a broken peer cannot grow one line without bound.
 */
const MAX_SERVER_FRAME_BYTES = 64 * 1024 * 1024;

/**
 * Frames held for a subscriber that has not arrived yet. The view subscribes as it mounts, so a
 * backlog this long means nothing is reading; the connection is closed rather than grown.
 */
export const MAX_EARLY_FRAMES = 1024;

export interface ISupervisedAttachConnection extends IAttachedSessionConnection {
  readonly driverId: string;
  /** Leave the session; secure connections also wait for the runtime to lock. */
  detach(): void | Promise<void>;
}

export async function openSupervisedAttach(
  id: string,
  mode: 'drive' | 'observe',
  root: string,
  expectedGeneration?: string,
  options: ISupervisedControlDeadline = {},
): Promise<ISupervisedAttachConnection> {
  const { socket, driverId, rest } = await openSupervisedAttachSocket(id, mode, root, expectedGeneration, options);
  return createSupervisedAttachConnection(socket, driverId, rest);
}

/**
 * `rest` is the handshake's trailing data. Buffer it and subsequent frames until the first
 * subscriber arrives, then deliver the entire backlog in order.
 */
export function createSupervisedAttachConnection(
  socket: IControlChannel,
  driverId: string,
  rest: string,
): ISupervisedAttachConnection {
  const listeners = new Set<(message: TServerMessage) => void>();
  const early: TServerMessage[] = [];
  const dispatch = (message: TServerMessage): void => {
    if (listeners.size === 0) {
      if (early.length >= MAX_EARLY_FRAMES) {
        socket.destroy();
        return;
      }
      early.push(message);
      return;
    }
    for (const listener of [...listeners]) listener(message);
  };
  let buffered = rest;
  const drain = (): void => {
    let end = buffered.indexOf('\n');
    while (end !== -1 && !socket.destroyed) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      if (line.trim() !== '') {
        const decoded = decodeFrame(line, decodeServerMessage);
        // A frame this client cannot read is skipped; the next snapshot request recovers the state.
        if (decoded.ok) dispatch(decoded.message);
      }
      end = buffered.indexOf('\n');
    }
    if (Buffer.byteLength(buffered, 'utf8') > MAX_SERVER_FRAME_BYTES) socket.destroy();
  };
  socket.on('data', (chunk: string) => {
    buffered += chunk;
    drain();
  });
  socket.on('error', () => socket.destroy());
  drain();
  socket.resume();
  return {
    driverId,
    send: (message) => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) for (const message of early.splice(0)) listener(message);
      return () => { listeners.delete(listener); };
    },
    onClose: (listener) => {
      if (socket.destroyed) {
        queueMicrotask(listener);
        return () => undefined;
      }
      socket.once('close', listener);
      return () => { socket.off('close', listener); };
    },
    detach: () => { socket.destroy(); },
  };
}
