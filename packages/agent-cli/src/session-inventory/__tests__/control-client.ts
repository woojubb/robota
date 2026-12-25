/**
 * A program of this user at the control endpoint of a started session, speaking for itself instead of
 * through the product's own requests. The carrier says where the endpoint is: a socket file, or on
 * Windows a pipe, which no directory lists and which has to be served by the registered process.
 */
import { once } from 'node:events';

import {
  connectControlSocket,
  readRegistration,
  sessionDirectory,
  type IControlChannel,
} from '@robota-sdk/agent-local-host';

/** The start the session registered, which a request has to name. */
export function generationOf(root: string, id: string): string {
  const { generation } = readRegistration(sessionDirectory(root, id), id);
  if (generation === undefined) throw new Error('The session registered no generation.');
  return generation;
}

export async function connectToControl(root: string, id: string): Promise<IControlChannel> {
  const client = await connectControlSocket(sessionDirectory(root, id), id);
  await once(client, 'connect');
  // A client that is still writing when the endpoint ends is told so as an error.
  client.on('error', () => client.destroy());
  return client;
}

/** One request line out and the one reply line back. */
export async function askControl(
  root: string,
  id: string,
  frame: unknown,
): Promise<Record<string, unknown>> {
  const client = await connectToControl(root, id);
  try {
    client.setEncoding('utf8');
    let received = '';
    const replied = new Promise<void>((resolve, reject) => {
      client.on('data', (chunk: string) => {
        received += chunk;
        if (received.includes('\n')) resolve();
      });
      client.once('close', () =>
        reject(new Error(`The endpoint closed before its reply line: ${received}`)),
      );
    });
    client.write(`${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n`);
    await replied;
    return JSON.parse(received.slice(0, received.indexOf('\n'))) as Record<string, unknown>;
  } finally {
    client.destroy();
  }
}
