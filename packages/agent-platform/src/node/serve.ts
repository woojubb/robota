import { createServer, type IncomingMessage, type Server } from 'node:http';

import { MAX_BODY_BYTES } from '../adapters/transport/http.js';

/** Serve a fetch-standard handler on a Node HTTP server. The handlers know nothing about Node. */
export function serveFetch(
  handler: (req: Request) => Promise<Response>,
  options: { port: number; bind: string; maxBodyBytes?: number },
): Promise<Server> {
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const server = createServer((nodeReq, nodeRes) => {
    void (async () => {
      try {
        const request = await toRequest(nodeReq, maxBodyBytes);
        if (!request) {
          nodeRes.writeHead(413, { 'content-type': 'application/json' });
          nodeRes.end('{"error":{"code":"payload_too_large","message":"Request body too large"}}');
          return;
        }
        const response = await handler(request);
        nodeRes.writeHead(response.status, Object.fromEntries(response.headers));
        nodeRes.end(Buffer.from(await response.arrayBuffer()));
      } catch {
        nodeRes.writeHead(500, { 'content-type': 'application/json' });
        nodeRes.end(
          '{"error":{"code":"internal","message":"The server could not complete the request"}}',
        );
      }
    })();
  });
  // Bound how long a client may take to send a request; a long-poll response is not limited by it.
  server.requestTimeout = 30_000;
  return new Promise((resolve) => server.listen(options.port, options.bind, () => resolve(server)));
}

/** The request, or undefined when its body is larger than allowed: never a silently truncated body. */
async function toRequest(
  nodeReq: IncomingMessage,
  maxBodyBytes: number,
): Promise<Request | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of nodeReq) {
    size += (chunk as Buffer).length;
    if (size > maxBodyBytes) return undefined;
    chunks.push(chunk as Buffer);
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(nodeReq.headers)) {
    if (typeof value === 'string') headers.set(name, value);
  }
  const method = nodeReq.method ?? 'GET';
  const url = new URL(nodeReq.url ?? '/', `http://${nodeReq.headers.host ?? 'localhost'}`);
  return new Request(url, {
    method,
    headers,
    ...(method === 'GET' || method === 'HEAD' ? {} : { body: Buffer.concat(chunks) }),
  });
}
