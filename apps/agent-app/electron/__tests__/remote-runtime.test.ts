import { execFileSync } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  DesktopRemoteRuntime,
  loadDesktopRemoteConfig,
  REMOTE_RUNTIME_FAILURE,
} from '../remote-runtime.js';

import type { IRemotePermission } from '../remote-runtime.js';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

const HANG_BOUND_MS = 20_000;
const NOW = 1_000_000;
const DRIVE_TOKEN = 'd'.repeat(43);
const APPROVAL_TOKEN = 'o'.repeat(43);
const OPERATOR_JWT = 'synthetic-operator-jwt';
const OWNER_JWT = `header.${Buffer.from(JSON.stringify({ session: 'owned-session' })).toString('base64url')}.synthetic-signature`;

type TFrame = Record<string, unknown>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** What one peer received, in order. */
function inbox<T>() {
  const items: T[] = [];
  const checks = new Set<() => void>();
  return {
    items,
    add(item: T): void {
      items.push(item);
      for (const check of [...checks]) check();
    },
    /** Settles in the `add` that delivers the `count`th matching item. */
    received(matches: (item: T) => boolean, count = 1): Promise<void> {
      return new Promise((resolve) => {
        const check = (): void => {
          if (items.filter(matches).length < count) return;
          checks.delete(check);
          resolve();
        };
        checks.add(check);
        check();
      });
    },
  };
}

/** A clock that stands still, and a deadline that passes only when the test says so. */
function heldTime() {
  const armed = new Set<() => void>();
  return {
    armed,
    now: () => NOW,
    armDeadline: vi.fn((expire: () => void) => {
      armed.add(expire);
      return () => {
        armed.delete(expire);
      };
    }),
    passDeadline: () => {
      expect(armed.size).toBe(1);
      for (const expire of armed) expire();
    },
  };
}

/** Settles when this process, as an HTTPS client, has read the first bytes of a response body. */
function responseBodyBegun(): Promise<void> {
  const begun = deferred<void>();
  const watch = (message: unknown): void => {
    (message as { response: IncomingMessage }).response.once('data', () => begun.resolve());
  };
  subscribe('http.client.response.finish', watch);
  onTestFinished(() => void unsubscribe('http.client.response.finish', watch));
  return begun.promise;
}

/** Owner-only credentials and connection file for the gateway at `publicUrl`. */
function writeConfig(publicUrl: string, caFile?: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-client-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'credential'), OWNER_JWT, { mode: 0o600 });
  writeFileSync(join(directory, 'operator'), OPERATOR_JWT, { mode: 0o600 });
  const configFile = join(directory, 'config');
  writeFileSync(
    configFile,
    JSON.stringify({
      version: 1,
      publicUrl,
      binding: 'owner',
      credentialFile: join(directory, 'credential'),
      operatorCredentialFile: join(directory, 'operator'),
      ...(caFile === undefined ? {} : { caFile }),
    }),
    { mode: 0o600 },
  );
  return configFile;
}

it('refuses a connection file that others can read', () => {
  const configFile = writeConfig('https://127.0.0.1/desktop');
  chmodSync(configFile, 0o644);
  expect(() => loadDesktopRemoteConfig(configFile)).toThrow(REMOTE_RUNTIME_FAILURE);
});

// A runtime reads its credentials only from files without group or other mode bits. Windows reports
// those bits on every file, so no runtime can start there.
describe.skipIf(process.platform === 'win32')(
  'a desktop remote runtime',
  { timeout: HANG_BOUND_MS },
  () => {
    let certificates: string;
    // Node cannot issue a certificate, so these tests need an `openssl` that accepts `-addext`.
    beforeAll(() => {
      certificates = mkdtempSync(join(tmpdir(), 'desktop-client-tls-'));
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          join(certificates, 'key'),
          '-out',
          join(certificates, 'ca'),
          '-days',
          '1',
          '-subj',
          '/CN=127.0.0.1',
          '-addext',
          'subjectAltName=IP:127.0.0.1',
        ],
        { stdio: 'ignore' },
      );
      chmodSync(join(certificates, 'ca'), 0o644);
    }, HANG_BOUND_MS);
    afterAll(() => rmSync(certificates, { recursive: true, force: true }));

    /** The owner's HTTPS gateway: pairs, records approvals and accepts the upstream session. */
    async function openGateway(
      options: { expiresAt?: number; stallPairing?: boolean; ignoreUpgrade?: boolean } = {},
    ) {
      const exchanges = inbox<{
        url?: string;
        authorization?: string;
        operator?: string | string[];
        body: TFrame;
      }>();
      const upgrades = inbox<{ url?: string; authorization?: string }>();
      const frames = inbox<TFrame>();
      const upstream = deferred<WebSocket>();
      const stalled = deferred<ServerResponse>();
      const ignored = deferred<Duplex>();
      const wss = new WebSocketServer({ noServer: true });
      const server = createServer(
        {
          cert: readFileSync(join(certificates, 'ca')),
          key: readFileSync(join(certificates, 'key')),
        },
        async (req, res) => {
          let raw = '';
          for await (const bytes of req) raw += String(bytes);
          exchanges.add({
            url: req.url,
            authorization: req.headers.authorization,
            operator: req.headers['x-desktop-operator-authorization'],
            body: JSON.parse(raw) as TFrame,
          });
          if (req.url !== '/desktop/pair') {
            res.writeHead(204).end();
          } else if (options.stallPairing) {
            res.writeHead(200);
            res.write(' ');
            stalled.resolve(res);
          } else {
            res.setHeader('content-type', 'application/json');
            res.end(
              JSON.stringify({
                binding: 'owner',
                generation: 1,
                session: 'owned-session',
                token: DRIVE_TOKEN,
                approvalToken: APPROVAL_TOKEN,
                expiresAt: options.expiresAt ?? NOW + 60_000,
              }),
            );
          }
        },
      );
      server.on('upgrade', (req, socket, head) => {
        upgrades.add({ url: req.url, authorization: req.headers.authorization });
        if (options.ignoreUpgrade) {
          ignored.resolve(socket);
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          ws.on('message', (data) => frames.add(JSON.parse(String(data)) as TFrame));
          ws.send(
            JSON.stringify({ type: 'session_status', status: { sessionId: 'owned-session' } }),
          );
          upstream.resolve(ws);
        });
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      onTestFinished(async () => {
        for (const client of wss.clients) client.terminate();
        server.closeAllConnections();
        await new Promise<void>((done) => server.close(() => done()));
      });
      const configFile = writeConfig(
        `https://127.0.0.1:${(server.address() as { port: number }).port}/desktop`,
        join(certificates, 'ca'),
      );
      return {
        config: loadDesktopRemoteConfig(configFile),
        exchanges,
        upgrades,
        frames,
        upstream: upstream.promise,
        stalled: stalled.promise,
        ignored: ignored.promise,
      };
    }

    async function openRuntime(approve = vi.fn(async (_event: IRemotePermission) => true)) {
      const gateway = await openGateway();
      const time = heldTime();
      const runtime = new DesktopRemoteRuntime(gateway.config, approve, time);
      onTestFinished(() => runtime.close());
      const endpoint = await runtime.start();
      return { gateway, runtime, endpoint, time, approve, upstream: await gateway.upstream };
    }

    /** A renderer connection that records every frame from its first one. */
    async function connect(url: string, origin?: string) {
      const ws = new WebSocket(url, origin ? { headers: { origin } } : undefined);
      onTestFinished(() => ws.terminate());
      ws.on('error', () => undefined);
      const messages = inbox<TFrame>();
      ws.on('message', (data) => messages.add(JSON.parse(String(data)) as TFrame));
      await once(ws, 'open');
      return { ws, messages };
    }

    const localServer = (runtime: DesktopRemoteRuntime): Server =>
      (runtime as unknown as { server: Server }).server;

    it('keeps remote credentials in the host and binds native approval separately from renderer traffic', async () => {
      const { gateway, endpoint, approve, upstream } = await openRuntime();
      expect(gateway.exchanges.items).toMatchObject([
        {
          url: '/desktop/pair',
          authorization: `Bearer ${OWNER_JWT}`,
          operator: `Bearer ${OPERATOR_JWT}`,
        },
      ]);
      expect(gateway.upgrades.items).toMatchObject([{ authorization: `Bearer ${DRIVE_TOKEN}` }]);
      expect(gateway.upgrades.items[0]!.url).not.toContain(DRIVE_TOKEN);

      const client = await connect(endpoint.url);
      client.ws.send(JSON.stringify({ type: 'submit', prompt: 'remote message' }));
      await gateway.frames.received((frame) => frame.prompt === 'remote message');

      upstream.send(
        JSON.stringify({
          type: 'permission_request',
          event: { id: 'operation', toolName: 'Write', input: { path: '/remote/work.txt' } },
        }),
      );
      await gateway.exchanges.received((exchange) => exchange.url === '/desktop/approval');
      expect(approve).toHaveBeenCalledOnce();
      expect(gateway.exchanges.items).toHaveLength(2);
      expect(gateway.exchanges.items[1]).toMatchObject({
        authorization: `Bearer ${APPROVAL_TOKEN}`,
        body: {
          binding: 'owner',
          generation: 1,
          id: 'operation',
          digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
          allow: true,
        },
      });

      // The renderer gets frames in order, so the last one closes the list of what it was sent.
      upstream.send(JSON.stringify({ type: 'last' }));
      await client.messages.received((frame) => frame.type === 'last');
      expect(client.messages.items.map((frame) => frame.type)).toEqual([
        'session_status',
        'permission_request',
        'last',
      ]);
      const seen = endpoint.url + JSON.stringify(client.messages.items);
      for (const secret of [OWNER_JWT, OPERATOR_JWT, DRIVE_TOKEN, APPROVAL_TOKEN])
        expect(seen).not.toContain(secret);
    });

    it('drops a renderer that answers a permission request, and its answer goes nowhere', async () => {
      const { gateway, endpoint } = await openRuntime();
      const client = await connect(endpoint.url);
      const dropped = once(client.ws, 'close');
      client.ws.send(
        JSON.stringify({ type: 'permission-response', id: 'operation', result: true }),
      );
      await dropped;
      // Each renderer connection asks upstream for the messages; the second request would arrive
      // after a forwarded answer.
      await connect(endpoint.url);
      await gateway.frames.received((frame) => frame.type === 'get-messages', 2);
      expect(gateway.frames.items.map((frame) => frame.type)).not.toContain('permission-response');
    });

    it('refuses a foreign origin, a wrong token and a malformed upgrade', async () => {
      const { runtime, endpoint } = await openRuntime();
      await expect(connect(endpoint.url, 'https://hostile.example')).rejects.toThrow('403');
      await expect(connect(endpoint.url.replace(/token=.*/u, 'token=wrong'))).rejects.toThrow(
        '403',
      );
      expect(() =>
        localServer(runtime).emit(
          'upgrade',
          { url: '//[', headers: {} },
          new PassThrough(),
          Buffer.alloc(0),
        ),
      ).not.toThrow();
    });

    it('closes while a refused peer keeps its side of the connection open', async () => {
      const { runtime, endpoint } = await openRuntime();
      const halfOpen = netConnect({ host: '127.0.0.1', port: endpoint.port, allowHalfOpen: true });
      onTestFinished(() => void halfOpen.destroy());
      let rejection = '';
      halfOpen.on('data', (bytes) => {
        rejection += String(bytes);
      });
      halfOpen.write(
        `GET /?token=wrong HTTP/1.1\r\nHost: 127.0.0.1:${endpoint.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n`,
      );
      await once(halfOpen, 'end');
      expect(rejection).toContain('403');
      expect(halfOpen.writable).toBe(true);
      await runtime.close();
    });

    it('withdraws the local endpoint when the remote session ends', async () => {
      const { runtime, endpoint, upstream } = await openRuntime();
      const client = await connect(endpoint.url);
      const withdrawn = once(client.ws, 'close');
      upstream.terminate();
      await withdrawn;
      await runtime.close();
      expect(localServer(runtime).listening).toBe(false);
    });

    it.each([
      ['has expired', NOW],
      ['lasts longer than a minute', NOW + 60_001],
    ])('refuses a pairing that %s', async (_case, expiresAt) => {
      const gateway = await openGateway({ expiresAt });
      const runtime = new DesktopRemoteRuntime(gateway.config, async () => false, heldTime());
      onTestFinished(() => runtime.close());
      await expect(runtime.start()).rejects.toThrow(REMOTE_RUNTIME_FAILURE);
    });

    it('gives up a response that has begun but does not end by the deadline', async () => {
      const gateway = await openGateway({ stallPairing: true });
      const time = heldTime();
      const begun = responseBodyBegun();
      const runtime = new DesktopRemoteRuntime(gateway.config, async () => false, time);
      const refused = expect(runtime.start()).rejects.toThrow(REMOTE_RUNTIME_FAILURE);
      const response = await gateway.stalled;
      const abandoned = once(response, 'close');
      await begun;
      expect(time.armDeadline).toHaveBeenCalledOnce();
      time.passDeadline();
      await refused;
      await abandoned;
      expect(response.writableEnded).toBe(false);
    });

    it('gives up an upstream that accepts the connection but never answers the upgrade', async () => {
      const gateway = await openGateway({ ignoreUpgrade: true });
      const time = heldTime();
      const runtime = new DesktopRemoteRuntime(gateway.config, async () => false, time);
      const refused = expect(runtime.start()).rejects.toThrow(REMOTE_RUNTIME_FAILURE);
      const socket = await gateway.ignored;
      onTestFinished(() => void socket.destroy());
      // The runtime drops the connection, which reaches this side as an end or as a reset.
      socket.on('error', () => undefined);
      socket.on('end', () => socket.destroy());
      const abandoned = new Promise<void>((done) => socket.once('close', () => done()));
      socket.resume();
      time.passDeadline();
      await refused;
      await abandoned;
    });

    it('leaves no deadline behind once the remote session is open', async () => {
      const { time } = await openRuntime();
      expect(time.armDeadline).toHaveBeenCalledTimes(2);
      expect(time.armed.size).toBe(0);
    });

    it('allows a step five seconds by default', async () => {
      const gateway = await openGateway({ stallPairing: true });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      onTestFinished(() => void vi.useRealTimers());
      const runtime = new DesktopRemoteRuntime(gateway.config, async () => false);
      const refused = expect(runtime.start()).rejects.toThrow(REMOTE_RUNTIME_FAILURE);
      await gateway.stalled;
      vi.advanceTimersByTime(4_999);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(1);
      expect(vi.getTimerCount()).toBe(0);
      await refused;
    });
  },
);
