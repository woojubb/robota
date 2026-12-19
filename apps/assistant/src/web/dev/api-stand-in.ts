/**
 * The server as far as the pages can tell, in the memory of the development server, so that they can be
 * built and looked at on their own. It is never part of a build.
 *
 * `/app?scene=day&lang=ko` opens a scene of `scenes.ts` afresh; without one it goes on where it was.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Plugin } from 'vite';

import { LOCALES, PERSON_HEADER, type TErrorCode, type TRouteName } from '../../shared/contract';
import { HANDLERS } from './routes';
import { bare, SCENES } from './scenes';
import { Refused, type IWorld } from './world';

const STATUS: Partial<Record<TErrorCode, number>> = { signed_out: 401, not_found: 404 };

async function bodyOf(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return parts.length > 0 ? JSON.parse(Buffer.concat(parts).toString('utf8')) : undefined;
}

async function answerMe(world: IWorld, method: string, url: URL, body: unknown): Promise<unknown> {
  const path = url.pathname.slice('/api/me'.length);
  for (const name of Object.keys(HANDLERS) as TRouteName[]) {
    const [verb, pattern = ''] = name.split(' ');
    const match = new RegExp(`^${pattern.replace(':id', '([^/]+)')}$`, 'u').exec(path);
    if (verb !== method || !match) continue;
    const input = { id: match[1] ?? '', query: Object.fromEntries(url.searchParams), body };
    return (HANDLERS[name] as (world: IWorld, given: typeof input) => unknown)(world, input);
  }
  throw new Refused('not_found');
}

async function answer(world: IWorld, request: IncomingMessage, url: URL): Promise<unknown> {
  const method = request.method ?? 'GET';
  const body = await bodyOf(request);
  if (world.broken && !url.pathname.endsWith('/start') && url.pathname !== '/api/session')
    throw new Refused('unavailable');
  if (url.pathname.startsWith('/api/me/')) {
    const named = request.headers[PERSON_HEADER];
    if (!world.signedIn || (url.pathname !== '/api/me/start' && named !== world.person))
      throw new Refused('signed_out');
    return answerMe(world, method, url, body);
  }
  if (url.pathname === '/api/session/code') return { requestId: 'r' };
  if (url.pathname !== '/api/session') throw new Refused('not_found');
  if (method === 'GET') return { signedIn: world.signedIn, signUp: true };
  world.signedIn = method === 'POST';
  return method === 'POST' ? { isNew: false } : {};
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(body));
}

export function apiStandIn(): Plugin {
  let world: IWorld = bare('ko');
  return {
    name: 'assistant:api-stand-in',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url ?? '/', 'http://localhost');
        const name = url.searchParams.get('scene') ?? '';
        const lang = LOCALES.find((one) => one === url.searchParams.get('lang')) ?? 'ko';
        const scene = SCENES[name]?.(lang);
        if (scene) world = { ...scene, person: name };
        if (!url.pathname.startsWith('/api/')) return next();
        answer(world, request, url).then(
          (body) => reply(response, 200, body),
          (error: unknown) => {
            const code = error instanceof Refused ? error.code : 'unavailable';
            reply(response, STATUS[code] ?? 503, { error: { code, message: code } });
          },
        );
      });
    },
  };
}
