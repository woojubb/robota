import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { FileConversationStore } from './node';
import type { FileStoreCheckpoint } from './node';
import type { ConversationClaim } from './store-types';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const roots: string[] = [];

/** The child as plain JavaScript, built once, so no case waits for a loader before the kill. */
let child: string;
let built: string;

beforeAll(async () => {
  built = await mkdtemp(join(tmpdir(), 'roundtable-crash-child-'));
  child = join(built, 'child.cjs');
  await build({
    entryPoints: [join(packageRoot, 'src', 'file-store-crash-child.ts')],
    outfile: child,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'error',
  });
});

afterAll(() => rm(built, { recursive: true, force: true }));

/** Starts the built child with only what it reads, and ends it with the test if it is still running. */
function startChild(env: Record<string, string>) {
  return new Promise<{ killed: boolean; status: number | null; stderr: string }>((resolve) => {
    // Windows cannot start a process without its system directory.
    const platform = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
    const running = execFile(
      process.execPath,
      [child],
      { env: { ...platform, ...env } },
      (_error, stdout, stderr) => {
        // Windows has no signals: killing a process ends it abnormally with no signal, no reply and
        // no error text.
        const killed =
          running.signalCode === 'SIGKILL' ||
          (process.platform === 'win32' &&
            running.exitCode !== 0 &&
            stdout === '' &&
            stderr === '');
        resolve({ killed, status: running.exitCode, stderr });
      },
    );
    onTestFinished(() => void running.kill('SIGKILL'));
  });
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A store with one conversation at revision 1 and a long-lived claim, all acknowledged. */
async function acknowledged() {
  const root = await mkdtemp(join(tmpdir(), 'roundtable-crash-'));
  roots.push(root);
  const store = new FileConversationStore({ root });
  await store.create('room', { step: 0 });
  const claim = await store.claim('room', 'parent', 600_000);
  await store.commit({ claim, expectedRevision: 0, operationId: 'one', state: { step: 1 } });
  return { root, claim };
}

function reopen(root: string, now: () => number = Date.now) {
  return new FileConversationStore({ root, now });
}

function run(
  root: string,
  operation: 'commit' | 'renew' | 'claim',
  killAt: FileStoreCheckpoint | '',
  claim?: ConversationClaim,
) {
  return startChild({
    STORE_ROOT: root,
    STORE_OPERATION: operation,
    STORE_KILL_AT: killAt,
    STORE_CLAIM: JSON.stringify(claim ?? null),
  });
}

const isScratch = (name: string): boolean => name.startsWith('.tmp-');

async function entries(root: string, ...path: string[]): Promise<string[]> {
  const hex = Buffer.from('room', 'utf8').toString('hex');
  return (await readdir(join(root, hex, ...path))).sort();
}

/** What a directory of the room holds as data; the scratch file a killed writer left is not part of it. */
async function names(root: string, ...path: string[]): Promise<string[]> {
  return (await entries(root, ...path)).filter((name) => !isScratch(name));
}

/** The scratch files a killed writer left in a directory of the room. */
async function scratch(root: string, ...path: string[]): Promise<string[]> {
  return (await entries(root, ...path)).filter(isScratch);
}

describe('FileConversationStore after a real process kill', () => {
  it('lets the child finish when nothing kills it', async () => {
    const { root, claim } = await acknowledged();
    const done = await run(root, 'commit', '', claim);
    expect(done.status, done.stderr).toBe(0);
    expect(await reopen(root).load('room')).toMatchObject({ revision: 2, state: { step: 2 } });
  });

  it.each<FileStoreCheckpoint>(['temp-write', 'temp-synced'])(
    'a commit killed at %s leaves no revision, a scratch file nobody reads, and a clean retry',
    async (point) => {
      const { root, claim } = await acknowledged();
      expect((await run(root, 'commit', point, claim)).killed).toBe(true);
      const store = reopen(root);
      expect(await store.load('room')).toMatchObject({ revision: 1, state: { step: 1 } });
      expect(await store.lookupOperation('room', 'victim')).toBeUndefined();
      expect(await store.lookupOperation('room', 'one')).toMatchObject({ revision: 1 });
      expect(await names(root, 'revisions')).toEqual(['0.json', '1.json']);
      const left = await scratch(root, 'revisions');
      expect(left).toHaveLength(1);
      const retried = await store.commit({
        claim,
        expectedRevision: 1,
        operationId: 'victim',
        state: { step: 2 },
      });
      expect(retried.revision).toBe(2);
      expect(await scratch(root, 'revisions')).toEqual(left);
    },
  );

  it('a commit killed after the link is found once, by load and by receipt', async () => {
    const { root, claim } = await acknowledged();
    expect((await run(root, 'commit', 'linked', claim)).killed).toBe(true);
    const store = reopen(root);
    expect(await store.load('room')).toMatchObject({ revision: 2, state: { step: 2 } });
    const receipt = await store.lookupOperation('room', 'victim');
    expect(receipt).toMatchObject({ revision: 2 });
    const retried = await store.commit({
      claim,
      expectedRevision: 1,
      operationId: 'victim',
      state: { step: 2 },
    });
    expect(retried).toEqual(receipt);
    expect(await names(root, 'revisions')).toEqual(['0.json', '1.json', '2.json']);
  });

  it.each<FileStoreCheckpoint>(['claim-write', 'claim-synced', 'claim-linked'])(
    'a renewal killed at %s leaves the highest generation authoritative',
    async (point) => {
      const { root, claim } = await acknowledged();
      expect((await run(root, 'renew', point, claim)).killed).toBe(true);
      const store = reopen(root);
      const renewed = await store.renew(claim, 1_000);
      expect(renewed.fence).toBe(claim.fence);
      expect(await names(root)).toEqual(['claims', 'revisions']);
      expect((await names(root, 'claims')).length).toBe(1);
    },
  );

  it.each<[FileStoreCheckpoint, number]>([
    ['claim-write', 2],
    ['claim-synced', 2],
    ['claim-linked', 3],
  ])('a claim killed at %s never has its fence issued twice', async (point, nextFence) => {
    const { root, claim } = await acknowledged();
    await reopen(root).release(claim);
    expect((await run(root, 'claim', point)).killed).toBe(true);
    let now = Date.now();
    const store = reopen(root, () => now);
    if (point === 'claim-linked') {
      // The child's claim reached disk with fence 2, so it is still owned until its lease ends.
      await expect(store.claim('room', 'parent', 1_000)).rejects.toMatchObject({ code: 'busy' });
      now += 200_000;
    }
    const next = await store.claim('room', 'parent', 1_000);
    expect(next.fence).toBe(nextFence);
    expect(await names(root)).toEqual(['claims', 'revisions']);
    expect((await names(root, 'claims')).length).toBe(1);
  });
});
