import { spawn } from 'node:child_process';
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

/** The longest delay a timer takes: giving up exits with 1 too, so it must not be able to come first. */
const NEVER_MS = 2 ** 31 - 1;

/** The exit code of the helper. */
function run(script: string, environment: Record<string, string>): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script], {
      env: { PATH: process.env.PATH ?? '', ...environment },
      stdio: 'ignore',
    });
    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
}

async function helper(
  action: string,
  answer: (exchange: IExchange) => void,
  timeoutMs = NEVER_MS,
): Promise<{ code: number | null; sent: string }> {
  let sent = '';
  const port = await channel((exchange) => {
    sent = exchange.received;
    answer(exchange);
  });
  const code = await run(maintenanceHelperScript(port, timeoutMs), {
    PERSONAL_AGENT_MAINTENANCE_REQUEST: request(action),
  });
  return { code, sent };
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

  it.each([
    ['quiesce', 'idle'],
    ['resume', 'released'],
    ['stop', 'stopping'],
  ])(
    'sends a %s exactly as it was given, then half-closes, and exits 0 on the hoped-for %s',
    async (action, status) => {
      const result = await helper(action, reply(status));
      expect(result).toEqual({ code: 0, sent: request(action) });
    },
  );

  it.each(['quiesce', 'stop'])('exits 2 when the unit is busy, for a %s', async (action) => {
    expect((await helper(action, reply('busy'))).code).toBe(2);
  });

  it.each(
    ['quiesce', 'resume', 'stop'].flatMap((action) => [
      ['unsupported', action, 3] as const,
      ['conflict', action, 4] as const,
      ['denied', action, 5] as const,
    ]),
  )('exits for a unit that answers %s to a %s as status %i', async (status, action, code) => {
    expect((await helper(action, reply(status))).code).toBe(code);
  });

  it.each([
    ['ingress', 40],
    ['browser', 41],
    ['processes', 42],
    ['checkpoint', 43],
    ['state', 44],
    ['idle', 45],
    ['lease', 6],
    ['constructor', 6],
    ['private error text', 6],
    [['state'], 6],
  ] as const)('reports only the recognized stop step %j through exit %i', async (step, code) => {
    const result = await helper('stop', ({ socket }) => {
      socket.write(JSON.stringify({ status: 'failed', step, message: 'private error text' }));
    });
    expect(result.code).toBe(code);
  });

  it('disregards a stop step on other requests', async () => {
    const result = await helper('quiesce', ({ socket }) => {
      socket.end(JSON.stringify({ status: 'failed', step: 'state' }));
    });
    expect(result.code).toBe(1);
  });

  it('exits 6 for a stop that failed on an older unit', async () => {
    expect((await helper('stop', reply('failed'))).code).toBe(6);
  });

  // The next two units answer and keep the connection open: the helper must close its own side. One
  // that waited for the unit would not end at all.
  it('exits 6 for a failed stop without waiting for the unit to close, which the unit may itself be waiting for', async () => {
    const result = await helper('stop', ({ socket }) => {
      socket.write(JSON.stringify({ status: 'failed' }));
    });
    expect(result.code).toBe(6);
  });

  it('exits 0 for stopping without waiting for the unit to close, which the unit may itself be waiting for', async () => {
    const result = await helper('stop', ({ socket }) => {
      socket.write(JSON.stringify({ status: 'stopping' }));
    });
    expect(result.code).toBe(0);
  });

  it('exits 0 for stopping when the unit closes the connection itself straight after answering', async () => {
    const result = await helper('stop', ({ socket }) => {
      socket.write(JSON.stringify({ status: 'stopping' }), () => socket.destroy());
    });
    expect(result.code).toBe(0);
  });

  it.each([
    ['quiesce', 'stopping'],
    ['quiesce', 'released'],
    ['quiesce', 'failed'],
    ['quiesce', 'constructor'],
    ['quiesce', 'toString'],
    ['resume', 'idle'],
    ['resume', 'busy'],
    ['resume', 'failed'],
    ['stop', 'idle'],
    ['stop', 'released'],
  ])('exits 1 for an answer that does not fit the action: %s, %s', async (action, status) => {
    expect((await helper(action, reply(status))).code).toBe(1);
  });

  it.each([
    ['is not JSON', 'idle'],
    ['has no status', '{"state":"idle"}'],
    ['has a status that is not a string', '{"status":42}'],
    ['is too long', JSON.stringify({ status: 'idle', pad: 'x'.repeat(5_000) })],
    ['is empty', ''],
    ['stops in the middle', '{"status":"id'],
  ])('exits 1 for an answer that %s', async (_what, answer) => {
    expect((await helper('quiesce', ({ socket }) => socket.end(answer))).code).toBe(1);
  });

  it('exits 1 when the unit drops the connection without answering', async () => {
    expect((await helper('stop', ({ socket }) => socket.destroy())).code).toBe(1);
  });

  it('gives up by itself with 1 when the unit never answers', async () => {
    expect((await helper('quiesce', () => undefined, 400)).code).toBe(1);
  });

  it('exits 1 when nothing listens', async () => {
    // The system never hands port 1 to a listener that asks for any free port.
    const environment = { PERSONAL_AGENT_MAINTENANCE_REQUEST: request('stop') };
    expect(await run(maintenanceHelperScript(1, NEVER_MS), environment)).toBe(1);
  });

  it.each<[string, Record<string, string>]>([
    ['is missing', {}],
    ['is not JSON', { PERSONAL_AGENT_MAINTENANCE_REQUEST: 'not json' }],
    ['names an unknown action', { PERSONAL_AGENT_MAINTENANCE_REQUEST: request('restart') }],
    ['names an inherited property', { PERSONAL_AGENT_MAINTENANCE_REQUEST: request('__proto__') }],
  ])('exits 1 when the request in its environment %s', async (_what, environment) => {
    const port = await channel(() => undefined);
    expect(await run(maintenanceHelperScript(port, NEVER_MS), environment)).toBe(1);
  });
});
