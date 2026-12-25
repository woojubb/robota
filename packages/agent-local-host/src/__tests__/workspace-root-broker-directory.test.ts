import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
} from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  BROKER_LOCK_NAME,
  BROKER_SOCKET_NAME,
  claimBrokerNamespaceDirectory,
} from '../workspace-root-broker-directory.js';
import { startWorkspaceRootBroker } from './helpers/patient-broker.js';
import { manualTimers } from './fixtures/manual-broker-timers.js';

const owner = process.getuid?.() ?? -1;
const roots: string[] = [];
const servers: Array<{ close(): Promise<void> }> = [];

// A Unix socket path is limited to about 100 bytes, which the platform temp directory on macOS exceeds.
function fixture() {
  const parent = mkdtempSync('/tmp/rbd-');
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

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// A Windows broker keeps its lock inside the user-state root and its pipe has no file: there is no shared directory to clean.
describe.skipIf(process.platform === 'win32')('a broker leaves no directory behind', () => {
  async function start(parent: string, directory: string) {
    const state = join(parent, 'state');
    const { timers, tick } = manualTimers();
    const broker = await startWorkspaceRootBroker(
      join(directory, BROKER_SOCKET_NAME),
      directory,
      join(state, 'workspace-trust.json'),
      { timers },
    );
    servers.push(broker);
    /** Removes the user-state root and runs the check that notices, to the end of the close. */
    const removeState = async () => {
      rmSync(state, { recursive: true, force: true });
      tick();
      await broker.closed;
    };
    return { broker, removeState };
  }

  it('removes its directory once its user-state root is gone', async () => {
    const parent = fixture();
    const directory = makeDirectory(parent, namespaceName('a'));
    const { removeState } = await start(parent, directory);
    expect(existsSync(join(directory, `${BROKER_LOCK_NAME}.guard`))).toBe(true);

    await removeState();
    expect(existsSync(directory)).toBe(false);
  });

  it('keeps its directory when it is closed while its user-state root remains', async () => {
    const parent = fixture();
    const directory = makeDirectory(parent, namespaceName('a'));
    const { broker } = await start(parent, directory);
    await broker.close();
    expect(existsSync(directory)).toBe(true);
  });

  it('never removes a lock directory that is not a broker namespace directory', async () => {
    const parent = fixture();
    const directory = makeDirectory(parent, 'private');
    const { removeState } = await start(parent, directory);

    await removeState();
    expect(existsSync(directory)).toBe(true);
  });
});

// A Windows broker keeps its lock inside the user-state root and its pipe has no file: there is no shared directory to clean.
describe.skipIf(process.platform === 'win32')(
  'a start claims the directory it launches a broker in',
  () => {
    it('creates a missing directory and refuses a link without touching its target', () => {
      const parent = fixture();
      const created = join(parent, namespaceName('a'));
      claimBrokerNamespaceDirectory(created, owner);
      expect(statSync(created).isDirectory()).toBe(true);
      expect(statSync(created).mode & 0o077).toBe(0);

      const target = makeDirectory(parent, 'link-target');
      age(target);
      const before = statSync(target).mtimeMs;
      const link = join(parent, namespaceName('b'));
      symlinkSync(target, link);
      expect(() => claimBrokerNamespaceDirectory(link, owner)).toThrow('not owner-private');
      expect(statSync(target).mtimeMs).toBe(before);
    });
  },
);
