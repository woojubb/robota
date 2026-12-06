import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { join } from 'node:path';

import { CONSOLE_FILES, consoleResponse, type TAssets } from './assets.js';
import { MAX_BODY_BYTES } from './http.js';

/** Serve fetch-standard handler on a Node HTTP server. The handlers know nothing about Node. */
export function serveFetch(
  handler: (req: Request) => Promise<Response>,
  options: { port: number; bind: string },
): Promise<Server> {
  const server = createServer((nodeReq, nodeRes) => {
    void (async () => {
      try {
        const response = await handler(await toRequest(nodeReq));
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
  server.requestTimeout = 0;
  return new Promise((resolve) => server.listen(options.port, options.bind, () => resolve(server)));
}

async function toRequest(nodeReq: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of nodeReq) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES * 2) break;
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

/** Console files from a directory on disk. */
export function fileAssets(dir: string): TAssets {
  return async (path) => {
    const entry = CONSOLE_FILES[path];
    if (!entry) return undefined;
    try {
      return consoleResponse(await readFile(join(dir, entry.file)), entry.type);
    } catch {
      return undefined;
    }
  };
}
