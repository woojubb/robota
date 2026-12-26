import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createProcessOperationLock } from '@robota-sdk/agent-session/node';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BROKER_LOCK_NAME,
  BROKER_SOCKET_NAME,
  brokerNamespaceName,
  claimBrokerNamespaceDirectory,
  userRootNamespace,
} from '../workspace-root-broker-directory.js';
import {
  ensureWorkspaceRootBroker,
  removeStaleBrokerDirectories,
  workspaceRootBrokerEndpoint,
} from '../workspace-root-broker-process.js';
import { requestWorkspaceRootBroker, startWorkspaceRootBroker } from '../workspace-root-broker.js';
import { fixtureBrokerLauncher, neverLaunch } from './helpers/fixture-broker.js';

import type { IWorkspaceRootBrokerServe } from '../workspace-root-broker-process.js';

// Both wrappers run the real function unless a test hands one call a replacement.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});
vi.mock('../workspace-root-broker.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workspace-root-broker.js')>();
  const { requestWorkspaceRootBroker: request } = actual;
  return {
    ...actual,
    // Without a limit on silence, the pings of a start and a sweep included: only the broker ends a request.
    requestWorkspaceRootBroker: vi.fn<typeof request>((endpoint, asked, version) =>
      request(endpoint, asked, version, { timeoutMs: 0 })),
  };
});

const owner = process.getuid?.() ?? -1;
const roots: string[] = [];
const servers: Array<{ close(): Promise<void> }> = [];

// A Unix socket path is limited to about 100 bytes, which the platform temp directory on macOS exceeds.
function fixture() {
  const parent = mkdtempSync(process.platform === 'win32' ? join(tmpdir(), 'rbd-') : '/tmp/rbd-');
  roots.push(parent);
  return parent;
}

/** A namespace directory name of this user; `seed` is one hex digit repeated to the hash length. */
function namespaceName(seed: string, uid = owner): string {
  return `robota-root-${uid}-${seed.repeat(24)}`;
}

function makeDirectory(parent: string, name: string): string {
  const directory = join(parent, name);
  mkdirSync(directory, { mode: 0o700 });
  return directory;
}

function age(path: string): void {
  const longAgo = new Date(Date.now() - 60 * 60 * 1_000);
  utimesSync(path, longAgo, longAgo);
}

/** What a broker that was killed leaves behind: a released guard file and its socket file. */
function leaveCrashedBroker(directory: string): void {
  createProcessOperationLock(directory).tryAcquire(BROKER_LOCK_NAME)?.release();
  const killed = spawnSync(process.execPath, [
    '-e',
    "require('node:net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))",
    join(directory, BROKER_SOCKET_NAME),
  ]);
  expect(killed.signal).toBe('SIGKILL');
  age(directory);
}

/** Runs `during` while a sweep waits for the directory's socket to answer, then reports that nothing does. */
function duringNextPing(during: () => void): void {
  vi.mocked(requestWorkspaceRootBroker).mockImplementationOnce(async () => {
    during();
    throw new Error('No broker answers.');
  });
}

/**
 * A start in a shared directory of its own, with the sweeps it began. The user-state root lies inside
 * that directory, which `fixture` removes.
 */
function startInOwnDirectory() {
  const sharedDirectory = fixture();
  const userRoot = join(sharedDirectory, 'user');
  mkdirSync(userRoot);
  const sweeps: Promise<number>[] = [];
  return {
    sharedDirectory,
    directory: join(sharedDirectory, brokerNamespaceName(userRoot, owner)),
    sweeps,
    start: {
      userRoot,
      historyFile: join(userRoot, 'workspace-trust.json'),
      sharedDirectory,
      requestTimeoutMs: 0,
      onSweep: (done: Promise<number>) => void sweeps.push(done),
    },
  };
}

/** The limit of each ping since the mock was cleared, the ones of a sweep included. */
function limitsOfPings(): unknown[] {
  return vi.mocked(requestWorkspaceRootBroker).mock.calls
    .filter(([, request]) => request.op === 'ping')
    .map(([, , , options]) => options?.timeoutMs);
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// A Windows broker keeps its lock inside the user-state root and its pipe has no file: there is no shared directory to clean.
describe.skipIf(process.platform === 'win32')(
  'a start removes the directories of brokers that are gone',
  () => {
    it('removes a directory whose broker was killed', async () => {
      const parent = fixture();
      const directory = makeDirectory(parent, namespaceName('a'));
      leaveCrashedBroker(directory);

      expect(await removeStaleBrokerDirectories({ parent })).toBe(1);
      expect(existsSync(directory)).toBe(false);
    });

    it('keeps the directory of a live broker', async () => {
      const parent = fixture();
      const directory = makeDirectory(parent, namespaceName('a'));
      const endpoint = join(directory, BROKER_SOCKET_NAME);
      servers.push(await startWorkspaceRootBroker(endpoint, undefined, undefined, { requestTimeoutMs: 0 }));
      age(directory);

      expect(await removeStaleBrokerDirectories({ parent })).toBe(0);
      expect(existsSync(directory)).toBe(true);
      expect(await requestWorkspaceRootBroker(endpoint, { op: 'ping' })).toMatchObject({
        status: 'ready',
      });
    });

    it('keeps a directory whose guard is held although no socket answers', () => {
      const parent = fixture();
      const directory = makeDirectory(parent, namespaceName('a'));
      const guard = createProcessOperationLock(directory).tryAcquire(BROKER_LOCK_NAME);
      expect(guard).toBeDefined();
      age(directory);

      return removeStaleBrokerDirectories({ parent }).then((removed) => {
        guard?.release();
        expect(removed).toBe(0);
        expect(existsSync(directory)).toBe(true);
      });
    });

    it('keeps a directory too new to be told from one a broker is about to use', async () => {
      const parent = fixture();
      const directory = makeDirectory(parent, namespaceName('a'));

      expect(await removeStaleBrokerDirectories({ parent })).toBe(0);
      expect(existsSync(directory)).toBe(true);
    });

    it('keeps the directory the caller is about to use', async () => {
      const parent = fixture();
      const directory = makeDirectory(parent, namespaceName('a'));
      leaveCrashedBroker(directory);

      expect(await removeStaleBrokerDirectories({ parent, keep: directory })).toBe(0);
      expect(existsSync(directory)).toBe(true);
    });

    it('keeps a leftover directory that a start has claimed', async () => {
      const parent = fixture();
      const directory = makeDirectory(parent, namespaceName('a'));
      leaveCrashedBroker(directory);
      claimBrokerNamespaceDirectory(directory, owner);

      expect(await removeStaleBrokerDirectories({ parent })).toBe(0);
      expect(existsSync(directory)).toBe(true);
    });

    it('keeps a directory that a start claims while the sweep is checking it', async () => {
      const parent = fixture();
      const directory = makeDirectory(parent, namespaceName('a'));
      leaveCrashedBroker(directory);
      duringNextPing(() => claimBrokerNamespaceDirectory(directory, owner));

      expect(await removeStaleBrokerDirectories({ parent })).toBe(0);
      expect(existsSync(directory)).toBe(true);
    });

    it('keeps a directory that was replaced while the sweep was checking it', async () => {
      const parent = fixture();
      const directory = makeDirectory(parent, namespaceName('a'));
      leaveCrashedBroker(directory);
      duringNextPing(() => {
        renameSync(directory, join(parent, 'replaced'));
        makeDirectory(parent, namespaceName('a'));
        leaveCrashedBroker(directory);
      });

      expect(await removeStaleBrokerDirectories({ parent })).toBe(0);
      expect(existsSync(directory)).toBe(true);
      expect(existsSync(join(parent, 'replaced', BROKER_SOCKET_NAME))).toBe(true);
    });

    it('never removes an entry that is not exactly an owner-private namespace directory of this user', async () => {
      const parent = fixture();
      const kept: string[] = [];

      // Names that are not this user's namespace names, each a stale-looking directory.
      for (const name of [
        `robota-root-${owner}-${'a'.repeat(23)}`,
        `robota-root-${owner}-${'A'.repeat(24)}`,
        `robota-root-${owner}-${'a'.repeat(24)}-extra`,
        `robota-root-${owner + 1}-${'a'.repeat(24)}`,
        `other-root-${owner}-${'a'.repeat(24)}`,
      ]) {
        const directory = makeDirectory(parent, name);
        leaveCrashedBroker(directory);
        kept.push(directory);
      }

      // A link under a valid name, to a directory that would otherwise be removed.
      const target = makeDirectory(parent, 'link-target');
      leaveCrashedBroker(target);
      const link = join(parent, namespaceName('b'));
      symlinkSync(target, link);
      kept.push(link, target);

      // A file under a valid name.
      const file = join(parent, namespaceName('c'));
      writeFileSync(file, '');
      kept.push(file);

      // A group-accessible directory.
      const open = makeDirectory(parent, namespaceName('d'));
      chmodSync(open, 0o750);
      leaveCrashedBroker(open);
      kept.push(open);

      // A directory holding something a broker never writes.
      const foreignContent = makeDirectory(parent, namespaceName('e'));
      leaveCrashedBroker(foreignContent);
      writeFileSync(join(foreignContent, 'notes.txt'), 'mine');
      age(foreignContent);
      kept.push(foreignContent);

      // A directory the current user would own, seen by a caller of another user.
      const foreignOwner = makeDirectory(parent, namespaceName('f', owner + 1));
      leaveCrashedBroker(foreignOwner);
      kept.push(foreignOwner);

      expect(await removeStaleBrokerDirectories({ parent })).toBe(0);
      for (const path of kept) expect(existsSync(path), path).toBe(true);
      expect(existsSync(join(target, BROKER_SOCKET_NAME))).toBe(true);
      expect(await removeStaleBrokerDirectories({ parent, owner: owner + 1 })).toBe(0);
      expect(existsSync(foreignOwner)).toBe(true);
    });
  },
);

// A Windows broker keeps its lock inside the user-state root and its pipe has no file: there is no shared directory to clean.
describe.skipIf(process.platform === 'win32')(
  'a start claims the directory it launches a broker in',
  () => {
    it('renews a leftover directory before it spawns the broker', async () => {
      const { sharedDirectory, directory, sweeps, start } = startInOwnDirectory();
      mkdirSync(directory, { mode: 0o700 });
      leaveCrashedBroker(directory);
      // Another state root's leftover in the same shared directory, which this start's sweep removes.
      const other = makeDirectory(sharedDirectory, namespaceName('a'));
      leaveCrashedBroker(other);

      vi.mocked(requestWorkspaceRootBroker).mockClear();

      // The broker never starts: the stand-in child ends at once, which fails the start after the spawn.
      const { mtimeMs: leftAt } = statSync(directory);
      let renewedTo = 0;
      vi.mocked(spawn).mockImplementationOnce((() => {
        renewedTo = statSync(directory).mtimeMs;
        const child = Object.assign(new EventEmitter(), {
          connected: false,
          stderr: null,
          kill: () => true,
          disconnect: () => undefined,
          unref: () => undefined,
        });
        queueMicrotask(() => child.emit('exit', 1));
        return child;
      }) as unknown as typeof spawn);

      await expect(ensureWorkspaceRootBroker(start, fixtureBrokerLauncher)).rejects.toThrow(
        'could not be attached',
      );
      expect(renewedTo).toBeGreaterThan(leftAt);
      expect(await Promise.all(sweeps)).toEqual([1]);
      expect(existsSync(other)).toBe(false);
      // Before the launch, for the other root's leftover, and once the child had ended.
      expect(limitsOfPings()).toEqual([start.requestTimeoutMs, start.requestTimeoutMs, start.requestTimeoutMs]);
    });
  },
);

describe('a start runs the launcher the composition root supplies', () => {
  it('rejects an invalid ping limit before a missed ping can trigger a launch or removal', async () => {
    const { sharedDirectory, sweeps, start } = startInOwnDirectory();
    vi.mocked(requestWorkspaceRootBroker).mockClear();
    const requestTimeoutMs = Infinity;
    await expect(ensureWorkspaceRootBroker({ ...start, requestTimeoutMs }, neverLaunch))
      .rejects.toThrow('requestTimeoutMs');
    await expect(removeStaleBrokerDirectories({ parent: sharedDirectory, requestTimeoutMs }))
      .rejects.toThrow('requestTimeoutMs');
    expect(sweeps).toEqual([]);
    expect(limitsOfPings()).toEqual([]);
  });

  it('checks the launcher timer before spawning a broker', async () => {
    const { start, sweeps } = startInOwnDirectory();
    vi.mocked(spawn).mockClear();
    await expect(ensureWorkspaceRootBroker(start, (serve) => ({ ...fixtureBrokerLauncher(serve), startMs: 0 })))
      .rejects.toThrow('startMs');
    expect(spawn).not.toHaveBeenCalled();
    await Promise.all(sweeps);
  });

  it('launches one broker with the values it names and attaches to it afterwards', async () => {
    const { sharedDirectory, directory, sweeps, start } = startInOwnDirectory();
    const endpoint = workspaceRootBrokerEndpoint(start.userRoot, sharedDirectory);
    const place =
      process.platform === 'win32'
        ? {
            endpoint: `\\\\.\\pipe\\robota-root-${userRootNamespace(start.userRoot)}`,
            lockDirectory: join(start.userRoot, 'root-broker'),
          }
        : { endpoint: join(directory, BROKER_SOCKET_NAME), lockDirectory: directory };
    const asked: IWorkspaceRootBrokerServe[] = [];
    vi.mocked(spawn).mockClear();
    vi.mocked(requestWorkspaceRootBroker).mockClear();

    expect(
      await ensureWorkspaceRootBroker(start, (broker) => {
        asked.push(broker);
        return fixtureBrokerLauncher(broker);
      }),
    ).toBe(endpoint);
    const child = vi.mocked(spawn).mock.results[0]!.value as ReturnType<typeof spawn>;
    const exited = once(child, 'exit');
    try {
      expect(endpoint).toBe(place.endpoint);
      expect(asked).toEqual([{ ...place, historyFile: start.historyFile }]);
      // A live broker needs no launch: the launcher is not asked again, and no second sweep begins.
      expect(await ensureWorkspaceRootBroker(start, neverLaunch)).toBe(endpoint);
      expect(await Promise.all(sweeps)).toEqual([0]);
      // Before the launch, once the broker was ready, and for the second start.
      expect(limitsOfPings()).toEqual([start.requestTimeoutMs, start.requestTimeoutMs, start.requestTimeoutMs]);
    } finally {
      await requestWorkspaceRootBroker(endpoint, { op: 'stop' });
      await exited;
    }
  });
});
