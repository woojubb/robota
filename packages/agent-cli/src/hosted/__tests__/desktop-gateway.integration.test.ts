import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer as httpsServer, request as httpsRequest } from 'node:https';
import { createServer as httpServer, request as httpRequest } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  OrganizationAudit,
  OrganizationFileLedgerAnchor,
} from '@robota-sdk/agent-organization-host';
import { hostedWorkerCliFixture } from '../../__tests__/helpers/hosted-worker-cli.js';
import { scriptedHostedBroker } from '../../__tests__/helpers/hosted-scripted-broker.js';
import { followFrames, type ISocketFrame } from '../../__tests__/helpers/socket-frames.js';
import { createTestCertificate } from '../../__tests__/helpers/test-certificate.js';
import {
  organizationOwnerFixture,
  organizationOwnerAuditFixture,
} from './organization-owner-fixture.js';
import { HostedOrganizationControl } from '../hosted-organization-control.js';
import { HostedDesktopAuthorization } from '../desktop/authorization.js';
import { HostedDesktopAuthorityStore } from '../desktop/authority-store.js';
import { desktopPromptDigest, HostedDesktopWorkerPort } from '../desktop/worker-port.js';
import { HostedDesktopGateway } from '../desktop/gateway.js';

async function listen(server: ReturnType<typeof httpsServer>): Promise<number> {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as { port: number }).port;
}

// A hosted runtime proves its files from the POSIX owner and mode; Windows has neither.
it.skipIf(process.platform === 'win32').each(['/desktop/', '/'])(
  'connects the stock CLI worker through real TLS, pins its session, rejects hostile ingress, rotates reconnect credentials and withdraws active access',
  async (route) => {
    const directory = mkdtempSync(join(tmpdir(), 'desktop-tls-'));
    const custody = mkdtempSync(join(tmpdir(), 'desktop-company-anchor-'));
    const storeDirectory = mkdtempSync(join(tmpdir(), 'desktop-store-'));
    const storeCustody = mkdtempSync(join(tmpdir(), 'desktop-store-anchor-'));
    const { cert: ca, key } = createTestCertificate();
    const f = await hostedWorkerCliFixture();
    // No connection, request or authority check of the gateway runs out of time.
    const clock = { now: () => f.now, setTimeout: () => 0, clearTimeout: () => undefined };
    const nativeApp = process.env.DESKTOP_NATIVE_E2E_EXECUTABLE;
    if (!nativeApp) {
      // Credentials last a minute. Their clock stands still, except beside the native app, which
      // compares them with the real one.
      vi.setSystemTime(f.now);
      onTestFinished(() => void vi.useRealTimers());
    }
    const owner = organizationOwnerFixture(
      new OrganizationFileLedgerAnchor({ directory: custody, ledger: 'company' }),
      {
        tenant: f.f.config.identity.tenant,
        task: f.f.config.identity.task,
        actor: f.f.config.identity.actor,
        epoch: f.f.config.epoch,
      },
    );
    const a = organizationOwnerAuditFixture();
    const worker = {
      resource: f.f.config.worker.resource,
      identity: f.f.config.identity,
      grantId: owner.grant.id,
      epoch: owner.grant.epoch,
    };
    const control = new HostedOrganizationControl({
      ledger: owner.ledger,
      audit: new OrganizationAudit({
        stream: a.stream,
        publicKey: a.signer.publicKey,
        sink: a.sink,
        anchor: a.anchor,
      }),
      inventory: { list: async () => [worker], terminate: async () => undefined },
      actions: [],
      policyIntervalMs: 100,
      incidentOwners: {
        detection: 'security',
        containment: 'runtime',
        assessment: 'asset',
        recovery: 'owner',
        report: async () => undefined,
      },
    });
    const abort = new AbortController();
    let running: ReturnType<typeof f.run> | undefined;
    let workerPort: HostedDesktopWorkerPort | undefined;
    let gateway: HostedDesktopGateway | undefined;
    const clients = new Set<WebSocket>();
    const rawClients: ReturnType<typeof tlsConnect>[] = [];
    const signer = await generateKeyPair('EdDSA', { extractable: true });
    const jwk = {
      ...(await exportJWK(signer.publicKey)),
      kid: 'fixture',
      alg: 'EdDSA',
      use: 'sig',
    };
    let outage = false;
    let issuerUrl = '';
    const issuer = httpsServer({ ca, cert: ca, key }, (req, res) => {
      if (outage) {
        res.writeHead(503).end();
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify(
          req.url === '/jwks'
            ? { keys: [jwk] }
            : { issuer: issuerUrl, jwks_uri: `${issuerUrl}/jwks` },
        ),
      );
    });
    const server = httpsServer({ cert: ca, key });
    const proxy = httpServer();
    let proxyGateway: HostedDesktopGateway | undefined;
    const exchange = (
      url: string,
      options: {
        headers?: Record<string, string>;
        body?: string;
        signal?: AbortSignal;
        method?: string;
      } = {},
    ) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpsRequest(
          url,
          {
            ca,
            servername: 'localhost',
            method: options.method ?? 'POST',
            headers: options.headers,
            signal: options.signal,
          },
          (res) => {
            let body = '';
            res.on('data', (chunk) => {
              body += chunk;
            });
            res.on('end', () => resolve({ status: res.statusCode!, body }));
          },
        );
        req.once('error', reject);
        req.end(options.body);
      });
    const networkFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = Object.fromEntries(new Headers(init?.headers));
      const result = await exchange(String(input), {
        method: init?.method ?? 'GET',
        headers,
        signal: init?.signal ?? undefined,
      });
      return new Response(result.body, {
        status: result.status,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    try {
      const token = 'synthetic-private-runtime-token-123456789';
      const config = JSON.parse(readFileSync(f.execution, 'utf8'));
      writeFileSync(
        f.execution,
        JSON.stringify({ ...config, serve: { port: 0, workerPort: 0, token } }),
      );
      const effect = join(f.worker, 'approved.txt');
      let requestTool = false;
      let toolEffect = effect;
      let toolReturned = (): void => undefined;
      /** Settles when the worker answers the model with the result of its tool, so the tool is done. */
      const toolResult = (): Promise<void> =>
        new Promise((resolve) => {
          toolReturned = resolve;
        });
      const calls = scriptedHostedBroker(f.f, (body) => {
        const last = ((body.input ?? body.messages) as { type?: string; role?: string }[]).at(-1);
        if (last?.type === 'function_call_output' || last?.role === 'tool') toolReturned();
        // Only a turn offers tools; the call that names the session offers none and gets text.
        if (requestTool && (body.tools as unknown[] | undefined)?.length) {
          requestTool = false;
          return {
            tool: {
              name: 'Write',
              arguments: JSON.stringify({ filePath: toolEffect, content: 'APPROVED_ONCE' }),
            },
          };
        }
        return { content: 'REMOTE_DESKTOP_RESPONSE' };
      });
      const daemon = f.start(['--serve', '--no-session-persistence'], abort.signal);
      running = daemon.result;
      const [, endpoint] = await daemon.line(
        /^Hosted runtime daemon: (ws:\/\/127\.0\.0\.1:[1-9]\d*\/)$/u,
      );
      workerPort = await HostedDesktopWorkerPort.connect({
        endpoint: endpoint!,
        token,
        worker,
        control,
        clock,
      });
      issuerUrl = `https://127.0.0.1:${await listen(issuer)}`;
      const publicUrl = `https://127.0.0.1:${await listen(server)}${route}`;
      const baseUrl = publicUrl.replace(/\/$/u, '');
      const binding = {
        id: 'desktop-owner',
        user: 'alice',
        client: 'desktop',
        session: workerPort!.session,
        worker,
      };
      const authorization = new HostedDesktopAuthorization({
        publicUrl,
        issuer: issuerUrl,
        control,
        bindings: [binding],
        verifierDeps: { fetch: networkFetch, lookup: async () => ['127.0.0.1'] },
      });
      const store = new HostedDesktopAuthorityStore({
        directory: storeDirectory,
        anchor: new OrganizationFileLedgerAnchor({ directory: storeCustody, ledger: 'desktop' }),
        create: true,
      });
      gateway = new HostedDesktopGateway({
        server,
        authorization,
        store,
        ports: new Map([[binding.id, workerPort!]]),
        policyIntervalMs: 100,
        clock,
      });
      const mint = (operator = false) =>
        new SignJWT({
          tenant: worker.identity.tenant,
          task: worker.identity.task,
          session: binding.session,
          workload: worker.identity.runtime,
          epoch: worker.epoch,
          client_id: binding.client,
          scope: operator ? 'desktop:approve' : 'desktop:pair desktop:drive',
        })
          .setProtectedHeader({ alg: 'EdDSA', typ: 'at+jwt', kid: 'fixture' })
          .setIssuer(issuerUrl)
          .setAudience(operator ? `${baseUrl}/approval` : publicUrl)
          .setSubject(binding.user)
          .setJti(randomUUID())
          .setIssuedAt()
          .setExpirationTime('60s')
          .sign(signer.privateKey);
      const pair = async (jwt: string, headers: Record<string, string> = {}) =>
        exchange(`${baseUrl}/pair`, {
          headers: {
            authorization: `Bearer ${jwt}`,
            'content-type': 'application/json',
            ...headers,
          },
          body: JSON.stringify({ binding: binding.id }),
        });
      await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
      proxyGateway = new HostedDesktopGateway({
        server: proxy,
        authorization,
        store,
        ports: new Map([[binding.id, workerPort!]]),
        trustedProxies: ['127.0.0.1'],
        clock,
      });
      const proxyStatus = await new Promise<number>((done, fail) => {
        void mint().then((credential) => {
          const req = httpRequest(
            `http://127.0.0.1:${(proxy.address() as { port: number }).port}${route.replace(/\/$/u, '')}/pair`,
            {
              method: 'POST',
              headers: {
                host: new URL(publicUrl).host,
                'x-forwarded-host': new URL(publicUrl).host,
                'x-forwarded-proto': 'https',
                'x-forwarded-for': '192.0.2.1',
                authorization: `Bearer ${credential}`,
                origin: new URL(publicUrl).origin,
              },
            },
            (res) => {
              res.resume();
              res.once('end', () => done(res.statusCode!));
            },
          );
          req.once('error', fail);
          req.end(JSON.stringify({ binding: binding.id }));
        }, fail);
      });
      expect(proxyStatus).toBe(200);
      const upgradeOptions = {
        host: '127.0.0.1',
        port: Number(new URL(publicUrl).port),
        ca,
        allowHalfOpen: true,
      };
      const halfOpen = tlsConnect(upgradeOptions);
      rawClients.push(halfOpen);
      const rejection = new Promise<string>((done) => {
        let text = '';
        halfOpen.on('data', (bytes) => {
          text += String(bytes);
          if (text.includes('\r\n')) done(text);
        });
        halfOpen.once('end', () => done(text));
      });
      await new Promise<void>((done, fail) => {
        halfOpen.once('secureConnect', done);
        halfOpen.once('error', fail);
      });
      halfOpen.write(
        `GET ${new URL(`${baseUrl}/connect`).pathname}?binding=${binding.id}&generation=0 HTTP/1.1\r\nHost: ${new URL(publicUrl).host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n`,
      );
      expect(await rejection).toContain('403');
      const jwt = await mint();
      for (const headers of [
        { host: 'wrong.example' },
        { origin: 'https://hostile.example' },
        { 'x-forwarded-for': '127.0.0.1' },
        { 'x-forwarded-proto': 'http' },
      ] as Record<string, string>[]) {
        expect((await pair(jwt, headers)).status).toBe(403);
      }
      expect((await pair(await mint(true))).status).toBe(403);
      for (const operator of ['invalid-signature', await mint()]) {
        expect(
          (
            await pair(await mint(), {
              'x-desktop-operator-authorization': `Bearer ${operator}`,
            })
          ).status,
        ).toBe(403);
      }
      const paired = await pair(jwt);
      expect(paired.status, paired.body).toBe(200);
      const access = JSON.parse(paired.body) as {
        generation: number;
        token: string;
        approvalToken: string | null;
      };
      expect(access.approvalToken).toBeNull();
      expect(
        (
          await exchange(`${baseUrl}/approval`, {
            headers: { authorization: `Bearer ${access.token}` },
            body: JSON.stringify({
              binding: binding.id,
              generation: access.generation,
              id: 'forged',
              digest: '0'.repeat(64),
              allow: true,
            }),
          })
        ).status,
      ).toBe(403);
      expect((await pair(jwt)).status).toBe(403);
      const open = async (credentials: typeof access) => {
        const ws = new WebSocket(
          `${baseUrl.replace('https:', 'wss:')}/connect?binding=${binding.id}&generation=${credentials.generation}`,
          { ca, headers: { authorization: `Bearer ${credentials.token}` } },
        );
        clients.add(ws);
        const frames = followFrames(ws);
        ws.on('error', () => undefined);
        await once(ws, 'open');
        return { ws, frames };
      };
      const ofPinnedSession = (frame: ISocketFrame): boolean =>
        frame.type === 'session_status' &&
        (frame.status as { sessionId: string }).sessionId === binding.session;
      const first = await open(access);
      // A session client reads its role the moment it connects; the worker answers it through the port.
      first.ws.send(JSON.stringify({ type: 'get-surface-role' }));
      expect(await first.frames.first((frame) => frame.type === 'surface_role')).toEqual({
        type: 'surface_role',
        role: 'drive',
      });
      await first.frames.first(ofPinnedSession);
      expect(first.ws.readyState).toBe(WebSocket.OPEN);
      first.ws.send(JSON.stringify({ type: 'submit', prompt: 'Hello remote worker' }));
      await first.frames.first((frame) =>
        JSON.stringify(frame).includes('REMOTE_DESKTOP_RESPONSE'),
      );
      expect(calls.length).toBeGreaterThan(0);
      const activeClosed = new Promise<void>((resolve) => first.ws.once('close', () => resolve()));
      const updated = await pair(await mint());
      expect(updated.status).toBe(200);
      await activeClosed;
      await expect(open(access)).rejects.toThrow();
      const second = await open(JSON.parse(updated.body));
      await second.frames.first(ofPinnedSession);
      const removed = new Promise<void>((resolve) => second.ws.once('close', () => resolve()));
      second.ws.send(JSON.stringify({ type: 'permission-response', id: 'forged', result: true }));
      await removed;
      const racing = await Promise.all([pair(await mint()), pair(await mint())]);
      expect(racing.map((response) => response.status)).toEqual([200, 200]);
      const candidates = racing.map((response) => JSON.parse(response.body));
      candidates.sort((left, right) => left.generation - right.generation);
      await expect(open(candidates[0])).rejects.toThrow();
      const raceWinner = await open(candidates[1]);
      expect(raceWinner.ws.readyState).toBe(WebSocket.OPEN);
      const operatorPair = await pair(await mint(), {
        'x-desktop-operator-authorization': `Bearer ${await mint(true)}`,
      });
      expect(operatorPair.status, operatorPair.body).toBe(200);
      const operatorAccess = JSON.parse(operatorPair.body);
      const operatorClient = await open(operatorAccess);
      requestTool = true;
      operatorClient.ws.send(
        JSON.stringify({ type: 'submit', prompt: 'Write the requested file' }),
      );
      const prompt = (
        await operatorClient.frames.first((frame) => frame.type === 'permission_request')
      ).event as Record<string, unknown>;
      const approval = {
        binding: binding.id,
        generation: operatorAccess.generation,
        id: prompt.id,
        digest: desktopPromptDigest(prompt),
        allow: true,
      };
      const approve = (token: string, body = approval) =>
        exchange(`${baseUrl}/approval`, {
          headers: { authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        });
      expect(existsSync(effect)).toBe(false);
      expect((await approve(operatorAccess.token)).status).toBe(403);
      expect(
        (await approve(operatorAccess.approvalToken, { ...approval, digest: '0'.repeat(64) }))
          .status,
      ).toBe(403);
      const written = toolResult();
      expect((await approve(operatorAccess.approvalToken)).status).toBe(204);
      expect((await approve(operatorAccess.approvalToken)).status).toBe(403);
      await written;
      expect(readFileSync(effect, 'utf8')).toBe('APPROVED_ONCE');
      if (nativeApp) {
        const nativeModule = fileURLToPath(
          new URL('../../../../../apps/agent-app/e2e/remote-runtime-e2e.mjs', import.meta.url),
        );
        const { exerciseDesktopRemote } = await import(nativeModule);
        const nativeEffect = join(f.worker, 'native-approved.txt');
        writeFileSync(join(directory, 'cert.pem'), ca);
        const nativeWritten = toolResult();
        await exerciseDesktopRemote({
          directory,
          publicUrl,
          binding: binding.id,
          jwt: await mint(),
          operatorJwt: await mint(true),
          session: binding.session,
          requestTool: () => {
            toolEffect = nativeEffect;
            requestTool = true;
          },
        });
        await nativeWritten;
        expect(readFileSync(nativeEffect, 'utf8')).toBe('APPROVED_ONCE');
      }
      const current = await pair(await mint());
      const third = await open(JSON.parse(current.body));
      const stopped = new Promise<void>((resolve) => third.ws.once('close', () => resolve()));
      outage = true;
      await stopped;
      expect((await pair(await mint())).status).toBe(403);
      outage = false;
      const afterOutage = await pair(await mint());
      expect(afterOutage.status).toBe(200);
      const fourth = await open(JSON.parse(afterOutage.body));
      const revoked = new Promise<void>((resolve) => fourth.ws.once('close', () => resolve()));
      owner.ledger.revokeGrant(owner.grant.id);
      await revoked;
      expect((await pair(await mint())).status).toBe(403);
      expect(JSON.stringify(first.frames.received)).not.toContain(token);
      expect(JSON.stringify(first.frames.received)).not.toContain(access.token);
      outage = true;
      expect((await pair(await mint())).status).toBe(403);
      await gateway.close();
      // The raw upgrade above still holds its half of the socket; the gateway must have let go of it.
      await new Promise<void>((done) => server.close(() => done()));
    } finally {
      for (const raw of rawClients) raw.destroy();
      for (const ws of clients) ws.terminate();
      await proxyGateway?.close();
      await new Promise<void>((done) => proxy.close(() => done()));
      await gateway?.close();
      workerPort?.close();
      abort.abort();
      await running?.catch(() => undefined);
      await control.close();
      await f.close();
      owner.cleanup();
      await Promise.all(
        [server, issuer].map(
          (listener) => new Promise<void>((resolve) => listener.close(() => resolve())),
        ),
      );
      for (const path of [directory, custody, storeDirectory, storeCustody])
        rmSync(path, { recursive: true, force: true });
    }
  },
  120_000,
);
