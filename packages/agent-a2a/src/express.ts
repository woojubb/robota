import { A2A_PROTOCOL_VERSION, AGENT_CARD_PATH, AgentCard } from '@a2a-js/sdk';
import { InMemoryTaskStore } from '@a2a-js/sdk/server';
import { agentCardHandler, jsonRpcHandler, restHandler } from '@a2a-js/sdk/server/express';
import { Router } from 'express';

import { TextRequestHandler, textExecutor } from './executor.js';
import { serviceUrl } from './shared.js';

import type { TA2ARun } from './executor.js';
import type { TaskStore } from '@a2a-js/sdk/server';
import type { Request, RequestHandler } from 'express';

export type { IA2ARunContext, TA2ARun } from './executor.js';

export interface IA2AServerOptions {
  origin: string;
  name: string;
  description: string;
  version: string;
  skills?: readonly { id: string; name: string; description: string; tags: readonly string[] }[];
  /** Return a stable, unique account ID for a verified bearer token. */
  authenticate: (token: string) => string | undefined | Promise<string | undefined>;
  run: TA2ARun;
  /** For long-lived services supply a store scoped by user and tenant with a retention policy. */
  taskStore?: TaskStore;
}

/** Mount at the application root. Only the discovery card is public. */
export function createA2ARouter(options: IA2AServerOptions): Router {
  const base = serviceUrl(options.origin);
  if (base.pathname !== '/') throw new Error('Use the public origin of the A2A server.');
  const card = AgentCard.fromJSON({
    name: options.name,
    description: options.description,
    version: options.version,
    supportedInterfaces: [
      {
        url: base.origin + '/a2a',
        protocolBinding: 'JSONRPC',
        protocolVersion: A2A_PROTOCOL_VERSION,
      },
      {
        url: base.origin + '/a2a/rest',
        protocolBinding: 'HTTP+JSON',
        protocolVersion: A2A_PROTOCOL_VERSION,
      },
    ],
    capabilities: { streaming: true },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: 'Bearer' } } },
    securityRequirements: [{ schemes: { bearer: {} } }],
    skills: options.skills ?? [
      { id: 'chat', name: options.name, description: options.description, tags: ['text'] },
    ],
  });
  const requestHandler = new TextRequestHandler(
    card,
    options.taskStore ?? new InMemoryTaskStore(),
    textExecutor(options.run),
  );
  const principals = new WeakMap<Request, string>();
  const authorize: RequestHandler = async (req, res, next) => {
    const token = /^Bearer ([^\s]+)$/iu.exec(req.header('authorization') ?? '')?.[1];
    try {
      const principal = token && (await options.authenticate(token));
      if (principal?.trim()) {
        principals.set(req, principal);
        next();
        return;
      }
    } catch {
      res.sendStatus(503);
      return;
    }
    res.set('WWW-Authenticate', 'Bearer').sendStatus(401);
  };
  const userBuilder = async (req: Request) => {
    const userName = principals.get(req);
    if (!userName) throw new Error('A2A authentication required.');
    return { isAuthenticated: true, userName };
  };
  const router = Router();
  router.use('/' + AGENT_CARD_PATH, agentCardHandler({ agentCardProvider: requestHandler }));
  router.use('/a2a', authorize);
  router.use('/a2a/rest', restHandler({ requestHandler, userBuilder }));
  router.use('/a2a', jsonRpcHandler({ requestHandler, userBuilder }));
  return router;
}
