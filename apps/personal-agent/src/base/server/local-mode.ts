/**
 * The personal agent's local mode: the agent's chats on this machine, reached by the web GUI over a
 * loopback WebSocket and by scripts over a loopback HTTP API, both admitted by credentials minted
 * for this launch. The runtime keeps several chats live in a pool, and each page that connects has
 * its own place in it: it lists the saved chats, starts a new one or switches, without moving
 * anyone else. The HTTP API drives the chat the runtime started with.
 */
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

import { getRequestListener } from '@hono/node-server';
import {
  SESSION_POOL_MAX_LIVE,
  SessionPool,
  TransportRegistry,
  bindTransportAdapter,
  buildRuntimeSession,
  createMemoryTransportSettingsRepository,
  createServeSessionDirectory,
  resolveReusableEmptySessionId,
  startRuntimeHost,
} from '@robota-sdk/agent-framework';
import { createHttpTransport } from '@robota-sdk/agent-transport/http';
import { WsTransport } from '@robota-sdk/agent-transport/ws';

import { createPersonalAgent } from '../sessions/agent.js';
import { boundGuiPort, loadGuiPort, saveGuiPort } from './gui-port.js';
import { startLoopbackGuiServer } from '@robota-sdk/agent-local-host';

import { GUI_LABELS, guiHeadHtml, resolveGuiRoot } from './page.js';
import { createOwedRedactions } from '../sessions/owed-redactions.js';
import { assertUnsealed, createUnitActivity } from '../unit/activity.js';

import type { IHeldConversations } from '../sessions/live-sessions.js';
import type { IUnitActivity } from '../unit/activity.js';
import type { TPersonalApi } from './router.js';

import type { IAIProvider, IToolWithEventService, TPermissionMode } from '@robota-sdk/agent-core';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IPersonalAgent, IPersonalContributions } from '../sessions/agent.js';
import type {
  IRuntimeHostHandle,
  InteractiveSession,
  SessionRecipe,
  SessionSlot,
} from '@robota-sdk/agent-framework';
import type { ILoopbackGuiServer, ILoopbackGuiServerOptions } from '@robota-sdk/agent-local-host';

const LOOPBACK = '127.0.0.1';

/** Runs `close` once however many ask; a close that failed is run again by the next ask. */
function once(close: () => Promise<void>): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () =>
    (pending ??= close().catch((error: unknown) => {
      pending = undefined;
      throw error;
    }));
}

export interface ILocalModeOptions {
  /** What the features tell the sessions this agent runs. */
  readonly contributions: IPersonalContributions;
  readonly stateDir: string;
  readonly provider: IAIProvider;
  /** The model the provider profile names; sessions send it as written. */
  readonly model: string;
  readonly tools?: readonly IToolWithEventService[];
  readonly chatTools?: readonly IToolWithEventService[];
  readonly instructions?: string;
  readonly permissionMode?: TPermissionMode;
  /** Serve the web GUI (default true). */
  readonly gui?: boolean;
  /** The built web UI to serve; defaults to the one the app builds. */
  readonly webRoot?: string;
  /**
   * The personal API the web UI calls, served beside it behind the same access cookie. Each request is
   * handed the addresses the page is served at.
   */
  readonly api?: TPersonalApi;
  /** The one path another site sends the person's browser back to, such as a sign-in's redirect. */
  readonly landing?: ILoopbackGuiServerOptions['landing'];
  /** WebSocket port; omitted lets the system choose a free one. */
  readonly wsPort?: number;
  /**
   * A fixed loopback port for the web UI, so an address registered in advance (a sign-in's redirect
   * with a service that requires one) stays valid across restarts; omitted reuses the last port.
   */
  readonly guiPort?: number;
  /**
   * Publish the web UI through a TLS reverse proxy on this host. Everything still listens on
   * loopback; the proxy forwards the public host to the GUI port, and `/ws/` to the WebSocket port.
   */
  readonly server?: IServerExposure;
  /**
   * The unit's admission: it is the `sessionActivity` of every session this agent runs, and a debt a
   * forget still owes counts as pending on it. Absent, the agent has one nobody pauses.
   */
  readonly activity?: IUnitActivity;
}

export interface IServerExposure {
  /** Where people open the agent, such as `https://agent.example.com`. */
  readonly publicOrigin: string;
  readonly guiPort: number;
  readonly wsPort: number;
  /** The access code kept across restarts. */
  readonly accessCode: string;
}

/**
 * The addresses the person's browser reaches the page at: its loopback address, the `localhost` name of
 * the same port, and the public address when the agent is published. A sign-in with a service returns to
 * one of them.
 */
export function pageOrigins(pageUrl: string, publicOrigin: string | undefined): readonly string[] {
  const page = new URL(pageUrl);
  return [
    page.origin,
    `http://localhost:${page.port}`,
    ...(publicOrigin !== undefined ? [new URL(publicOrigin).origin] : []),
  ];
}

/** The WebSocket address the page is given when the agent is published at `publicOrigin`. */
export function publicWsUrl(publicOrigin: string, token: string): string {
  const url = new URL(publicOrigin);
  const scheme = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${url.host}/ws/?token=${encodeURIComponent(token)}`;
}

export interface ILocalMode {
  readonly agent: IPersonalAgent;
  /** The chat the runtime started with: the one the HTTP API drives. */
  readonly primary: InteractiveSession;
  readonly wsUrl: string;
  readonly httpUrl: string;
  /** The bearer every HTTP API request presents. */
  readonly httpToken: string;
  readonly gui?: ILoopbackGuiServer;
  /** The sessions this process runs and what their saves owe a forget: what the library's forget reaches. */
  readonly conversations: IHeldConversations;
  /** Saves every live chat's record durably, or throws; for a host that has stopped admitting work. */
  checkpoint(): void;
  /**
   * Lets every conversation's record go, after which none of them is saved again: for a host that ends
   * the process without `stop`, since the next start may be unable to tell that this one is gone.
   */
  releaseSessions(): void;
  /**
   * Stops taking connections on the web UI, the WebSocket and the HTTP API and drops the ones open, so
   * nothing outside the process can reach the agent's state any more. The sessions keep running.
   */
  closeIngress(): Promise<void>;
  stop(): Promise<void>;
}

export async function startLocalMode(options: ILocalModeOptions): Promise<ILocalMode> {
  const activity = options.activity ?? createUnitActivity();
  const owed = createOwedRedactions();
  // A debt is held in memory only: a process that exits with one would bring the forgotten text back.
  activity.count('owed redactions', () => owed.pending());
  const agent = createPersonalAgent({
    contributions: options.contributions,
    stateDir: options.stateDir,
    owedRedactions: owed,
    sessionActivity: activity,
    seal: activity,
    provider: options.provider,
    model: options.model,
    ...(options.tools !== undefined && { tools: options.tools }),
    ...(options.chatTools !== undefined && { chatTools: options.chatTools }),
    ...(options.instructions !== undefined && { instructions: options.instructions }),
    ...(options.permissionMode !== undefined && { permissionMode: options.permissionMode }),
  });

  const cleanups: (() => Promise<void>)[] = [];
  /** What `closeIngress` closes; each is also one of the cleanups, so a stop after it closes nothing twice. */
  const ingress: (() => Promise<void>)[] = [];
  const unwind = async (): Promise<void> => {
    for (const step of cleanups.splice(0).reverse()) await step().catch(() => undefined);
  };
  let wsUrl: string;
  let httpUrl: string;
  const httpToken = randomBytes(32).toString('base64url');
  let gui: ILoopbackGuiServer | undefined;
  let pageHeadHtml: string | undefined;
  let pendingGuiPort: { port: number; replace: boolean } | undefined;
  let primary: InteractiveSession;
  let pool: SessionPool<InteractiveSession> | undefined;
  try {
    if (options.gui !== false) {
      const webRoot = options.webRoot ?? resolveGuiRoot();
      if (webRoot === undefined)
        throw new Error('The web UI is not built: run `pnpm --filter robota-personal-agent build`');
      const remembered = options.server === undefined ? loadGuiPort(options.stateDir) : undefined;
      const port = options.server?.guiPort ?? options.guiPort ?? remembered ?? 0;
      const api = options.api;
      let started: ILoopbackGuiServer;
      try {
        started = await startLoopbackGuiServer({
          webRoot,
          headHtml: () => pageHeadHtml,
          labels: GUI_LABELS,
          port,
          ...(options.server !== undefined && {
            publicOrigin: options.server.publicOrigin,
            accessCode: options.server.accessCode,
          }),
          // The addresses come from this server, never from what a request says about itself.
          ...(api !== undefined && {
            api: (request) =>
              api(
                request,
                gui === undefined ? [] : pageOrigins(gui.url, options.server?.publicOrigin),
              ),
          }),
          ...(options.landing !== undefined && { landing: options.landing }),
        });
      } catch (error) {
        if (
          port !== 0 &&
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'EADDRINUSE'
        ) {
          throw new Error(
            `GUI port ${port} is in use. Stop the other process or choose --gui-port.`,
            { cause: error },
          );
        }
        throw error;
      }
      gui = started;
      const closeGui = once(() => started.close());
      ingress.push(closeGui);
      cleanups.push(closeGui);
      if (options.server === undefined) {
        const actualPort = boundGuiPort(port, started.url);
        if (remembered !== actualPort) {
          pendingGuiPort = {
            port: actualPort,
            replace: remembered !== undefined && options.guiPort !== undefined,
          };
        }
      }
    }
    const store = agent.runtime.sessionStore;
    if (store === undefined) throw new Error('The personal agent keeps no session store');
    // Each connected page gets its own place in the pool: its chat list, new chats and switches.
    const directory = createServeSessionDirectory<
      InteractiveSession,
      SessionSlot<InteractiveSession>
    >();
    let stopping = false;
    const publicUrl =
      options.server === undefined ? undefined : new URL(options.server.publicOrigin);
    const ws = new WsTransport({
      // Port 0 lets the system pick a free port; the transport reports the one it bound.
      port: options.server?.wsPort ?? options.wsPort ?? 0,
      // Behind the proxy the upgrade carries the public host and, from a browser, its origin.
      ...(publicUrl !== undefined && {
        allowedHosts: [publicUrl.hostname.toLowerCase()],
        allowedOrigins: [publicUrl.origin],
      }),
      maxRetries: 0,
      driverId: 'local:web',
      surface: 'browser',
      textAttachmentsEnabled: true,
      sessionBinder: directory,
    });
    const registry = new TransportRegistry(createMemoryTransportSettingsRepository());
    const stopTransports = once(async () => {
      stopping = true;
      await registry.stopAll();
    });
    ingress.push(stopTransports);
    /** A chat of this start, on the saved record it continues when there is one. */
    const chat = (resumeSessionId?: string): SessionRecipe => ({
      ...agent.chatRecipe(),
      ...(resumeSessionId !== undefined && { resumeSessionId }),
    });
    // A start continues the empty chat an earlier one left, or each start would add one to the list.
    // One another agent of this state directory is in is skipped: its writer claim would be refused.
    const emptyChat = resolveReusableEmptySessionId(store, agent.workspace, {
      isBusy: (sessionId) => store.hasWriter(sessionId),
    });
    const host: IRuntimeHostHandle = await startRuntimeHost({
      session: chat(emptyChat),
      transportRegistry: registry,
      bindTransports: (slot) => {
        const live = new SessionPool<InteractiveSession>({
          primary: slot.current,
          build: (resumeSessionId) => {
            // A chat opened or resumed once the stop has flushed the state would write it again.
            assertUnsealed(activity);
            return buildRuntimeSession(chat(resumeSessionId));
          },
          maxLive: SESSION_POOL_MAX_LIVE,
        });
        pool = live;
        // Registered as soon as there is something to release, so a start that fails after this
        // (a WebSocket port already taken, say) still stops the transports and closes the sessions.
        cleanups.push(async () => {
          await stopTransports();
          await live.shutdownAll('The personal agent is stopping');
        });
        directory.attach({
          pool: live,
          primary: slot.current,
          store,
          cwd: agent.workspace,
          isStopping: () => stopping,
        });
        registry.register(bindTransportAdapter(ws, slot));
      },
    });
    cleanups.push(async () => {
      stopping = true;
      await host.shutdown('The personal agent is stopping');
      await pool?.shutdownAll('The personal agent is stopping');
    });
    primary = host.session.current;
    const wsToken = ws.resolvedToken;
    if (wsToken === undefined || ws.boundPort === undefined)
      throw new Error('The WebSocket transport did not start');
    wsUrl = `ws://${LOOPBACK}:${ws.boundPort}/?token=${encodeURIComponent(wsToken)}`;
    // The page reaches the WebSocket the way people reach the page: through the proxy when published.
    const pageWsUrl =
      options.server === undefined ? wsUrl : publicWsUrl(options.server.publicOrigin, wsToken);

    const http = createHttpTransport({ admission: { token: httpToken } });
    http.attach(primary);
    await http.start();
    const stopHttp = once(() => http.stop().catch(() => undefined));
    ingress.push(stopHttp);
    cleanups.push(stopHttp);
    const httpServer: Server = createServer(getRequestListener(http.getApp().fetch));
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, LOOPBACK, () => resolve());
    });
    // An open SSE stream (a turn waiting on a prompt) must not hold shutdown, so connections are ended.
    const closeHttpServer = once(
      () =>
        new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
          httpServer.closeAllConnections();
        }),
    );
    ingress.push(closeHttpServer);
    cleanups.push(closeHttpServer);
    httpUrl = `http://${LOOPBACK}:${(httpServer.address() as AddressInfo).port}`;

    if (pendingGuiPort !== undefined) {
      const kept = saveGuiPort(options.stateDir, pendingGuiPort.port, pendingGuiPort.replace);
      if (kept !== pendingGuiPort.port)
        throw new Error('Another agent selected a GUI port; start again');
    }
    pageHeadHtml = guiHeadHtml(pageWsUrl, options.server !== undefined);
  } catch (error) {
    await unwind();
    throw error;
  }

  /** Every session this process runs: the chats clients are on, goal runs and messenger conversations. */
  const live = (): readonly InteractiveSession[] => [
    ...new Set([
      ...agent.liveSessions(),
      ...(pool?.listLive() ?? []).map((entry) => entry.session),
    ]),
  ];
  let stopped = false;
  return {
    agent,
    primary,
    wsUrl,
    httpUrl,
    httpToken,
    ...(gui !== undefined && { gui }),
    conversations: { owed, live },
    checkpoint() {
      if (pool === undefined) throw new Error('The agent keeps no session pool to checkpoint');
      pool.checkpointAll();
    },
    releaseSessions() {
      for (const session of live()) session.releaseSessionClaim();
    },
    async closeIngress() {
      const outcomes = await Promise.allSettled(ingress.map((close) => close()));
      const failed = outcomes.filter((outcome) => outcome.status === 'rejected');
      if (failed.length > 0) {
        throw new AggregateError(
          failed.map((outcome) => outcome.reason),
          'The agent could not stop taking connections',
        );
      }
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      await unwind();
    },
  };
}
