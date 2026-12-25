import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';

import { WebSocket } from 'ws';
import { describe, it, expect, vi, afterEach } from 'vitest';

import { WsTransport } from '../ws-transport-configurable.js';

import { openWsClient } from './ws-test-client.js';

import type { IInteractiveSession } from '@robota-sdk/agent-interface/session';

/**
 * Required loopback auth token. A configured token MUST be presented (query param or
 * `Sec-WebSocket-Protocol` subprotocol) or the socket is closed BEFORE any session data.
 *
 * Secure by default: when NO token is configured, the transport AUTO-MINTS one (`resolvedToken`),
 * so an unauthenticated connection is rejected; `{ open: true }` is the discouraged opt-out. Plus
 * defense-in-depth: the WS upgrade rejects a non-loopback `Host` (DNS rebinding) and a non-allowed browser
 * `Origin` at the handshake.
 */

function mockSession(): IInteractiveSession {
  return Object.assign(createTestInteractiveSession(), {
    getMessages: vi.fn().mockReturnValue([{ role: 'user', content: 'hi' }]),
    getExecutionWorkspaceSnapshot: vi.fn().mockReturnValue({ entries: [] }),
    on: vi.fn(),
    off: vi.fn(),
    submit: vi.fn(),
    abort: vi.fn(),
    cancelQueue: vi.fn(),
    executeCommand: vi.fn(),
    resolvePermission: vi.fn(),
    resolveAsk: vi.fn(),
  });
}

const started: WsTransport[] = [];

interface IStartConfig {
  token?: string;
  open?: boolean;
  /** Required alongside `open` — the transport refuses an opt-out nobody explained. */
  openReason?: string;
  allowedHosts?: readonly string[];
  allowedOrigins?: readonly string[];
}

/** Start a transport and return its port + the resolved token (auto-minted when none was configured). */
async function startOn(config: IStartConfig = {}): Promise<{ port: number; token?: string }> {
  const t = new WsTransport({ port: 0, ...config });
  t.attach(mockSession());
  await t.start();
  started.push(t);
  return { port: t.boundPort!, token: t.resolvedToken };
}

afterEach(async () => {
  while (started.length) await started.pop()!.stop();
});

/**
 * Connect and resolve with what the server did: `'messages'` if a `messages` frame arrives, `'closed:<code>'`
 * if the socket closes before one, `'refused:<status>'` if the upgrade is answered over HTTP, or
 * `'error:<code>'` if no server answers at all.
 */
function probe(
  port: number,
  opts: { token?: string; subprotocol?: string; headers?: Record<string, string> } = {},
): Promise<string> {
  const url = `ws://127.0.0.1:${port}${opts.token ? `?token=${encodeURIComponent(opts.token)}` : ''}`;
  const wsOpts = opts.headers ? { headers: opts.headers } : {};
  const ws = opts.subprotocol
    ? new WebSocket(url, opts.subprotocol, wsOpts)
    : new WebSocket(url, wsOpts);
  return new Promise<string>((resolve) => {
    const done = (v: string): void => {
      resolve(v);
      ws.close();
    };
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as { type: string };
      if (msg.type === 'messages') done('messages');
    });
    ws.on('unexpected-response', (request, response) => {
      done(`refused:${response.statusCode}`);
      request.destroy();
    });
    ws.on('close', (code) => done(`closed:${code}`));
    ws.on('error', (error: NodeJS.ErrnoException) => done(`error:${error.code}`));
  });
}

describe('WsTransport loopback auth', () => {
  it('attributes submissions with the trusted server-side surface driver id', async () => {
    let submitted!: () => void;
    const submission = new Promise<void>((resolve) => (submitted = resolve));
    const submit = vi.fn(async () => submitted());
    const session = Object.assign(mockSession(), { submit });
    const transport = new WsTransport({
      port: 0,
      open: true,
      openReason: 'surface-attribution regression test',
      driverId: 'app',
      surface: 'desktop-app',
    });
    transport.attach(session);
    await transport.start();
    started.push(transport);
    const client = openWsClient(transport.boundPort);
    await client.opened;

    client.send({ type: 'submit', prompt: 'attribute me' });
    await submission;

    expect(submit).toHaveBeenCalledWith('attribute me', undefined, undefined, {
      driverId: 'app',
      surface: 'desktop-app',
    });
    await client.close();
  });

  it('carries the driver id on the connection-open messages frame, so a client can learn its own id', async () => {
    // The crux of the own-driver-id feature: a client's first `messages` frame is where it
    // learns which of every subsequent `authored` message is its own. This is the one place that
    // sets it — decode-shape validation and the client reducer are covered elsewhere, but neither
    // would catch this specific line being broken or reverted.
    const transport = new WsTransport({
      port: 0,
      open: true,
      openReason: 'own-driver-id regression test',
      driverId: 'browser',
      surface: 'browser',
    });
    transport.attach(mockSession());
    await transport.start();
    started.push(transport);
    const client = openWsClient(transport.boundPort);
    const [firstMessagesFrame] = await client.next('messages');
    expect(firstMessagesFrame?.driverId).toBe('browser');
    await client.close();
  });

  it('accepts a connection presenting the correct token via query param', async () => {
    const { port } = await startOn({ token: 'secret-nonce' });
    expect(await probe(port, { token: 'secret-nonce' })).toBe('messages');
  });

  it('accepts the correct token via Sec-WebSocket-Protocol subprotocol', async () => {
    const { port } = await startOn({ token: 'secret-nonce' });
    expect(await probe(port, { subprotocol: 'secret-nonce' })).toBe('messages');
  });

  it('rejects a MISSING token before any session data is emitted', async () => {
    const { port } = await startOn({ token: 'secret-nonce' });
    expect(await probe(port)).toBe('closed:1008'); // never 'messages'
  });

  it('rejects a WRONG token before any session data is emitted', async () => {
    const { port } = await startOn({ token: 'secret-nonce' });
    expect(await probe(port, { token: 'not-the-nonce' })).toBe('closed:1008');
  });

  // ── Secure by default ────────────────────────────────────────────────────────────────
  it('NO token configured AUTO-MINTS one — unauthenticated rejected, minted token works', async () => {
    const { port, token } = await startOn({}); // secure by default
    expect(token).toBeTruthy();
    expect(await probe(port)).toBe('closed:1008');
    expect(await probe(port, { token })).toBe('messages');
  });

  it('the discouraged `open` opt-out restores unauthenticated behavior', async () => {
    const { port, token } = await startOn({
      open: true,
      openReason: 'the discouraged opt-out is the SUBJECT of this case',
    });
    expect(token).toBeUndefined();
    expect(await probe(port)).toBe('messages');
  });

  it('rejects a non-loopback Host at the upgrade (DNS-rebinding defense)', async () => {
    const { port, token } = await startOn({ token: 'secret-nonce' });
    expect(await probe(port, { token, headers: { host: 'evil.example.com' } })).toBe('refused:403');
  });

  it('accepts a loopback Host on a port-agnostic match', async () => {
    const { port, token } = await startOn({ token: 'secret-nonce' });
    expect(await probe(port, { token, headers: { host: `localhost:${port}` } })).toBe('messages');
  });

  it('rejects a non-allowed browser Origin at the upgrade', async () => {
    const { port, token } = await startOn({ token: 'secret-nonce' });
    expect(await probe(port, { token, headers: { origin: 'https://evil.example.com' } })).toBe(
      'refused:403',
    );
  });

  it('accepts a configured app Origin', async () => {
    const { port, token } = await startOn({
      token: 'secret-nonce',
      allowedOrigins: ['https://app.example.com'],
    });
    expect(await probe(port, { token, headers: { origin: 'https://app.example.com' } })).toBe(
      'messages',
    );
  });
});

describe('`open` takes a written reason here too', () => {
  // The first version filled a reason in for any caller that omitted one, which made WS the ONE
  // transport where `{ open: true }` alone was accepted — HTTP and WebRTC both refuse it. Review
  // found that: a reason invented on the caller's behalf reads, to the next person, as a decision
  // somebody made, and the whole point of requiring it is that nobody can produce one by accident.
  it('refuses an opt-out with no reason', () => {
    expect(() => new WsTransport({ port: 0, open: true })).toThrow(/openReason/);
  });

  it('accepts one that says why', () => {
    // Without this the fix would be "refuse every open transport", which is not the decision — an
    // open transport is legitimate, it just has to be chosen out loud.
    expect(
      () => new WsTransport({ port: 0, open: true, openReason: 'loopback only — no remote peer' }),
    ).not.toThrow();
  });
});
