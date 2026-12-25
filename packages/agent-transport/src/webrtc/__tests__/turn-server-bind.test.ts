/**
 * Why the relay could not listen decides what the user changes, so a failed bind says its cause.
 * What a test machine cannot reliably produce is injected here: the causes, and which numbered UDP
 * ports are free.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const bindErrors: NodeJS.ErrnoException[] = [];
/** The numbered ports in use: a socket that binds one gets any free port and goes by this number. */
const takenPorts = new Set<number>();

vi.mock('node:dgram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dgram')>();
  return {
    ...actual,
    createSocket: (type: 'udp4') => {
      const socket = actual.createSocket(type);
      const bind = socket.bind.bind(socket);
      const bindOwned = (port: number, host: string, done: () => void): typeof socket => {
        const failure =
          bindErrors.shift() ?? (takenPorts.has(port) ? errno('EADDRINUSE') : undefined);
        if (failure !== undefined) {
          setImmediate(() => socket.emit('error', failure));
          return socket;
        }
        if (port !== 0) {
          takenPorts.add(port);
          socket.address = () => ({ address: host, family: 'IPv4', port });
        }
        return bind(0, host, done);
      };
      return Object.assign(socket, { bind: bindOwned });
    },
  };
});

const { TurnServer } = await import('../turn-server.js');
const { TurnTestClient, relayedAddress } = await import('./turn-test-client.js');

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`bind ${code}`), { code, syscall: 'bind' });
}

afterEach(() => {
  bindErrors.length = 0;
  takenPorts.clear();
});

describe('a relay that cannot listen', () => {
  const authorize = (): Promise<undefined> => Promise.resolve(undefined);

  it('says a privileged port needs privileges, keeping the error as its cause', async () => {
    const failure = errno('EACCES');
    bindErrors.push(failure);
    const started = TurnServer.start({ host: '127.0.0.1', port: 80, authorize });
    await expect(started).rejects.toThrow(/UDP 127\.0\.0\.1:80: .*privilege/);
    await expect(started).rejects.toHaveProperty('cause', failure);
  });

  it('says the host is not an address of this machine', async () => {
    const failure = errno('EADDRNOTAVAIL');
    bindErrors.push(failure);
    const started = TurnServer.start({ host: '192.0.2.1', port: 3478, authorize });
    await expect(started).rejects.toThrow(/192\.0\.2\.1 is not an address of this machine/);
    await expect(started).rejects.toHaveProperty('cause', failure);
  });

  it('passes on a cause it has no words for', async () => {
    const failure = errno('EPERM');
    bindErrors.push(failure);
    const started = TurnServer.start({ host: '127.0.0.1', port: 3478, authorize });
    await expect(started).rejects.toThrow(/UDP 127\.0\.0\.1:3478: bind EPERM/);
    await expect(started).rejects.toHaveProperty('cause', failure);
  });
});

describe('a relay given a range of ports', () => {
  it('takes relayed ports from it, passing over one in use, and refuses once it is used up', async () => {
    takenPorts.add(50_001);
    const server = await TurnServer.start({
      host: '127.0.0.1',
      port: 0,
      relayPorts: { min: 50_000, max: 50_002 },
      authorize: (username) => Promise.resolve({ owner: username, password: 'pw' }),
    });
    const clients = await Promise.all(
      ['a', 'b', 'c'].map((name) => TurnTestClient.connect(server.address, name, 'pw')),
    );
    try {
      const ports: number[] = [];
      for (const client of clients.slice(0, 2)) {
        const answer = await client.allocate();
        expect(answer.ok).toBe(true);
        ports.push(relayedAddress(answer)!.port);
      }
      expect(ports.sort()).toEqual([50_000, 50_002]);
      expect((await clients[2]!.allocate()).code).toBe(508);
    } finally {
      for (const client of clients) client.close();
      await server.close();
    }
  });
});
