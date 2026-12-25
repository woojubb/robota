/**
 * A reverse proxy on this machine, as one stands in front of a published agent. Where a request goes is
 * asked when it arrives, so the proxy can listen before the agent does and stay while one agent takes
 * the place of another; with nowhere to go it answers 502, as a real one does.
 */
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { pipeline } from 'node:stream';

import type { AddressInfo } from 'node:net';

export interface IReverseProxy {
  readonly port: number;
  close(): Promise<void>;
}

export interface IProxyTarget {
  readonly port: number;
  readonly path: string;
}

export async function startReverseProxy(
  target: (path: string) => IProxyTarget | undefined,
): Promise<IReverseProxy> {
  const server = createServer((req, res) => {
    const unavailable = (): void => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    };
    const to = target(req.url ?? '/');
    if (to === undefined) return unavailable();
    // The Host the browser sent is kept, as the agent's own address rules are about it.
    const upstream = request(
      { host: '127.0.0.1', port: to.port, method: req.method, path: to.path, headers: req.headers },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        pipeline(answer, res, () => undefined);
      },
    );
    upstream.on('error', unavailable);
    req.pipe(upstream);
  });
  server.on('upgrade', (req, socket, head) => {
    const to = target(req.url ?? '/');
    if (to === undefined) {
      socket.destroy();
      return;
    }
    const upstream = connect(to.port, '127.0.0.1', () => {
      const lines = [`${req.method} ${to.path} HTTP/1.1`];
      for (let index = 0; index < req.rawHeaders.length; index += 2)
        lines.push(`${req.rawHeaders[index]}: ${req.rawHeaders[index + 1]}`);
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
