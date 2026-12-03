import { lstatSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { dirname, isAbsolute } from 'node:path';
import type { createMaintenanceControl } from './maintenance-control.js';

const MAX_REQUEST_BYTES = 4096;
const REQUEST_TIMEOUT_MS = 5000;
const MAX_CONNECTIONS = 32;

/**
 * One signed JSON request per connection, terminated by EOF. The socket does not authenticate
 * server responses to the host: a same-UID process can impersonate it. Host stop decisions require
 * an additional independently authenticated channel and durable host-side transition fence.
 */
export async function startMaintenanceSocket(options: {
  readonly path: string;
  readonly control: ReturnType<typeof createMaintenanceControl>;
}): Promise<{ close(): Promise<void> }> {
  if (!isAbsolute(options.path) || Buffer.byteLength(options.path) > 100) {
    throw new Error('An absolute maintenance socket path is required.');
  }
  const parent = lstatSync(dirname(options.path));
  if (!parent.isDirectory() || (parent.mode & 0o077) !== 0 || parent.uid !== process.getuid?.()) {
    throw new Error('The maintenance socket directory must be owned by the unit and private.');
  }
  const connections = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    if (connections.size >= MAX_CONNECTIONS) {
      socket.destroy();
      return;
    }
    connections.add(socket);
    socket.on('close', () => connections.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => socket.destroy());
    const chunks: Buffer[] = [];
    let bytes = 0;
    socket.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_REQUEST_BYTES) {
        socket.destroy();
        return;
      }
      chunks.push(chunk);
    });
    socket.on('end', () => {
      let response: ReturnType<typeof options.control.handle> = { status: 'denied' };
      try {
        const request: unknown = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
        response = options.control.handle(request);
      } catch {
        // Do not expose parser, socket, checkpoint or request contents to logs or the peer.
      }
      socket.end(JSON.stringify(response) + '\n');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.path, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  // Runtime socket errors must not expose requests or crash the unit.
  server.on('error', () => {});
  return {
    async close() {
      for (const socket of connections) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
