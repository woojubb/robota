import { execFile } from 'node:child_process';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import {
  MAINTENANCE_HELPER,
  MAINTENANCE_PORT,
  maintenanceHelperScript,
} from '../runtime/container/maintenance-helper.js';

const servers: Server[] = [];
const sockets = new Set<Socket>();

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

const request = (action: string): string =>
  JSON.stringify({ version: 1, action, accountId: 'alice', signature: 'sig' });

interface IExchange {
  /** What the unit's end read, up to the helper's half-close. */
  received: string;
  socket: Socket;
}

/** A unit's channel on a free loopback port, answering each connection as `answer` says. */
async function channel(answer: (exchange: IExchange) => void): Promise<number> {
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    let received = '';
    socket.setEncoding('utf8');
    socket.on('error', () => undefined);
    socket.on('data', (chunk: string) => (received += chunk));
    // The helper half-closes after it sent the request, so a complete request ends in 'end'.
    socket.on('end', () => answer({ received, socket }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

function run(
  script: string,
  environment: Record<string, string>,
): Promise<{ code: number | null; ms: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ['-e', script],
      { env: { PATH: process.env.PATH ?? '', ...environment }, timeout: 20_000 },
      () => undefined,
    );
    child.on('close', (code) => resolve({ code, ms: Date.now() - started }));
  });
}

async function helper(
  action: string,
  answer: (exchange: IExchange) => void,
  timeoutMs = 5_000,
): Promise<{ code: number | null; ms: number; sent: string }> {
  let sent = '';
  const port = await channel((exchange) => {
    sent = exchange.received;
    answer(exchange);
  });
  const result = await run(maintenanceHelperScript(port, timeoutMs), {
    PERSONAL_AGENT_MAINTENANCE_REQUEST: request(action),
  });
  return { ...result, sent };
}

const reply = (status: string) => (exchange: IExchange) =>
  exchange.socket.end(JSON.stringify({ status }));

describe('the maintenance helper run with a real node against a unit channel', () => {
  it('is the same program for the fixed channel, which is the literal loopback address and port', () => {
    expect(MAINTENANCE_HELPER).toBe(maintenanceHelperScript(7362, 8_000));
    expect(MAINTENANCE_PORT).toBe(7362);
    expect(MAINTENANCE_HELPER).toContain("host: '127.0.0.1', port: 7362");
    expect(MAINTENANCE_HELPER).not.toContain('localhost');
    expect(MAINTENANCE_HELPER).not.toContain('process.argv');
  });

  it('sends the request exactly as it was given, then half-closes, and exits 0 on the hoped-for answer', async () => {
    for (const [action, status] of [
      ['quiesce', 'idle'],
      ['resume', 'released'],
      ['stop', 'stopping'],
    ] as const) {
      const result = await helper(action, reply(status));
      expect(result).toMatchObject({ code: 0, sent: request(action) });
    }
  });

  it('exits 2 when the unit is busy, for a quiesce and for a stop', async () => {
    expect((await helper('quiesce', reply('busy'))).code).toBe(2);
    expect((await helper('stop', reply('busy'))).code).toBe(2);
  });

  it.each([
    ['unsupported', 3],
    ['conflict', 4],
    ['denied', 5],
  ] as const)('exits %s as status %i, for every action', async (status, code) => {
    for (const action of ['quiesce', 'resume', 'stop']) {
      expect((await helper(action, reply(status))).code).toBe(code);
    }
  });

  it('exits 6 for a stop that failed, which no other action can be answered with', async () => {
    expect((await helper('stop', reply('failed'))).code).toBe(6);
    expect((await helper('quiesce', reply('failed'))).code).toBe(1);
    expect((await helper('resume', reply('failed'))).code).toBe(1);
  });

  it('exits 6 for a failed stop without waiting for the unit to close, which the unit may itself be waiting for', async () => {
    const result = await helper('stop', ({ socket }) => {
      socket.write(JSON.stringify({ status: 'failed' }));
    });
    expect(result.code).toBe(6);
    expect(result.ms).toBeLessThan(4_000);
  });

  it('exits 0 for stopping without waiting for the unit to close, which the unit may itself be waiting for', async () => {
    const result = await helper('stop', ({ socket }) => {
      // The unit answers and keeps the connection open: the helper must close its own side.
      socket.write(JSON.stringify({ status: 'stopping' }));
    });
    expect(result.code).toBe(0);
    expect(result.ms).toBeLessThan(4_000);
  });

  it('exits 0 for stopping when the unit closes the connection itself straight after answering', async () => {
    const result = await helper('stop', ({ socket }) => {
      socket.write(JSON.stringify({ status: 'stopping' }), () => socket.destroy());
    });
    expect(result.code).toBe(0);
  });

  it('exits 1 for an answer that does not fit the action', async () => {
    expect((await helper('quiesce', reply('stopping'))).code).toBe(1);
    expect((await helper('quiesce', reply('released'))).code).toBe(1);
    expect((await helper('stop', reply('idle'))).code).toBe(1);
    expect((await helper('stop', reply('released'))).code).toBe(1);
    expect((await helper('resume', reply('idle'))).code).toBe(1);
    expect((await helper('resume', reply('busy'))).code).toBe(1);
    expect((await helper('quiesce', reply('constructor'))).code).toBe(1);
    expect((await helper('quiesce', reply('toString'))).code).toBe(1);
  });

  it('exits 1 for an answer that is not a JSON object with a status, or is too long', async () => {
    expect((await helper('quiesce', ({ socket }) => socket.end('idle'))).code).toBe(1);
    expect((await helper('quiesce', ({ socket }) => socket.end('{"state":"idle"}'))).code).toBe(1);
    expect((await helper('quiesce', ({ socket }) => socket.end('{"status":42}'))).code).toBe(1);
    const long = JSON.stringify({ status: 'idle', pad: 'x'.repeat(5_000) });
    expect((await helper('quiesce', ({ socket }) => socket.end(long))).code).toBe(1);
  });

  it('exits 1 when the unit closes without answering, or in the middle of an answer', async () => {
    expect((await helper('quiesce', ({ socket }) => socket.end())).code).toBe(1);
    expect((await helper('stop', ({ socket }) => socket.destroy())).code).toBe(1);
    expect((await helper('quiesce', ({ socket }) => socket.end('{"status":"id'))).code).toBe(1);
  });

  it('gives up by itself with 1 when the unit never answers', async () => {
    const result = await helper('quiesce', () => undefined, 400);
    expect(result.code).toBe(1);
    expect(result.ms).toBeLessThan(5_000);
  });

  it('exits 1 when nothing listens, and when its environment holds no usable request', async () => {
    const free = await channel(() => undefined);
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    expect(
      (
        await run(maintenanceHelperScript(port, 2_000), {
          PERSONAL_AGENT_MAINTENANCE_REQUEST: request('stop'),
        })
      ).code,
    ).toBe(1);
    const script = maintenanceHelperScript(free, 2_000);
    expect((await run(script, {})).code).toBe(1);
    expect((await run(script, { PERSONAL_AGENT_MAINTENANCE_REQUEST: 'not json' })).code).toBe(1);
    expect(
      (await run(script, { PERSONAL_AGENT_MAINTENANCE_REQUEST: request('restart') })).code,
    ).toBe(1);
    expect(
      (await run(script, { PERSONAL_AGENT_MAINTENANCE_REQUEST: request('__proto__') })).code,
    ).toBe(1);
  });
});
