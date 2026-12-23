import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import {
  PROCESS_OWNER_RECORD_NAME,
  createProcessScopedDirectory,
  inspectProcessScopedDirectories,
  sweepStaleProcessScopedDirectories,
} from '../index.js';
import { holdProcessScopedDirectory, leaveProcessScopedDirectory } from '../testing/index.js';
import { startMarkerProcess } from './marker-process.js';

const roots: string[] = [];
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function parentFolder(): string {
  const root = mkdtempSync(join(tmpdir(), 'process-scoped-'));
  roots.push(root);
  return join(root, 'scratch');
}

const PREFIX = 'spill-';

it('creates an owner-only folder named for this process, with its owner marker held inside', () => {
  const parent = parentFolder();
  const scoped = createProcessScopedDirectory(parent, PREFIX);
  cleanups.push(() => scoped.remove());

  expect(basename(scoped.path)).toMatch(new RegExp(`^spill-${process.pid}-[A-Za-z0-9]{6}$`, 'u'));
  expect(readdirSync(scoped.path)).toEqual([PROCESS_OWNER_RECORD_NAME]);
  if (process.platform !== 'win32') {
    expect(statSync(parent).mode & 0o777).toBe(0o700);
    expect(statSync(scoped.path).mode & 0o777).toBe(0o700);
  }
  expect(inspectProcessScopedDirectories(parent, PREFIX)).toEqual([
    {
      name: basename(scoped.path),
      path: scoped.path,
      holder: {
        owner: expect.objectContaining({ pid: process.pid }) as unknown,
        self: true,
        liveness: 'alive',
      },
    },
  ]);
  expect(sweepStaleProcessScopedDirectories(parent, PREFIX)).toEqual([]);
  expect(existsSync(scoped.path)).toBe(true);
});

it('is removed by its owner with everything in it, once', () => {
  const parent = parentFolder();
  const scoped = createProcessScopedDirectory(parent, PREFIX);
  mkdirSync(join(scoped.path, 'nested'));
  writeFileSync(join(scoped.path, 'nested', 'result.txt'), 'conversation content');

  scoped.remove();
  scoped.remove();
  expect(existsSync(scoped.path)).toBe(false);
  expect(inspectProcessScopedDirectories(parent, PREFIX)).toEqual([]);
});

it('lets go of a folder that something else already removed', () => {
  const parent = parentFolder();
  const scoped = createProcessScopedDirectory(parent, PREFIX);
  writeFileSync(join(scoped.path, 'result.txt'), 'conversation content');
  // What a process registers for removal at its end is removed with its marker still held.
  rmSync(scoped.path, { recursive: true, force: true });

  expect(() => scoped.remove()).not.toThrow();
  const again = createProcessScopedDirectory(parent, PREFIX);
  cleanups.push(() => again.remove());
  expect(inspectProcessScopedDirectories(parent, PREFIX)).toMatchObject([
    { path: again.path, holder: { self: true, liveness: 'alive' } },
  ]);
});

it.runIf(process.platform !== 'win32')(
  'uses a parent as it is when told not to prepare it (POSIX modes)',
  () => {
    const parent = parentFolder();
    mkdirSync(parent, { mode: 0o755 });
    const scoped = createProcessScopedDirectory(parent, PREFIX, { prepareParent: false });
    cleanups.push(() => scoped.remove());
    expect(statSync(parent).mode & 0o777).toBe(0o755);
    expect(statSync(scoped.path).mode & 0o777).toBe(0o700);
  },
);

it('sweeps the folder of an owner that is gone, and keeps one whose owner is alive or unknown', () => {
  const parent = parentFolder();
  const gone = leaveProcessScopedDirectory(parent, PREFIX, { pid: 101 }, 'gone00');
  const earlier = leaveProcessScopedDirectory(parent, PREFIX, { pid: 102 }, 'gone01');
  const elsewhere = leaveProcessScopedDirectory(
    parent,
    PREFIX,
    { pid: 103, hostname: 'another-machine', bootId: 'its-boot' },
    'other0',
  );
  const alive = holdProcessScopedDirectory(parent, PREFIX, { pid: 104 }, 'alive0');
  cleanups.push(() => alive.abandon());
  mkdirSync(join(gone, 'nested'));
  writeFileSync(join(gone, 'nested', 'result.txt'), 'conversation content');

  const found = inspectProcessScopedDirectories(parent, PREFIX);
  expect(
    Object.fromEntries(found.map((entry) => [basename(entry.path), entry.holder.liveness])),
  ).toEqual({
    'spill-101-gone00': 'gone',
    'spill-102-gone01': 'gone',
    'spill-103-other0': 'unknown',
    'spill-104-alive0': 'alive',
  });
  expect(found.every((entry) => !entry.holder.self)).toBe(true);

  expect([...sweepStaleProcessScopedDirectories(parent, PREFIX)].sort()).toEqual([
    'spill-101-gone00',
    'spill-102-gone01',
  ]);
  expect(existsSync(gone)).toBe(false);
  expect(existsSync(earlier)).toBe(false);
  expect(readdirSync(elsewhere).sort()).toEqual([PROCESS_OWNER_RECORD_NAME, 'content.txt']);
  expect(readdirSync(alive.path).sort()).toEqual([PROCESS_OWNER_RECORD_NAME, 'content.txt']);

  // Its owner ends without removing it, as a killed process does: the next sweep takes it.
  alive.abandon();
  expect(sweepStaleProcessScopedDirectories(parent, PREFIX)).toEqual(['spill-104-alive0']);
});

it('keeps the folder of a process that runs, and sweeps it once that process was killed', async () => {
  const parent = parentFolder();
  const other = await startMarkerProcess();
  cleanups.push(() => other.kill());
  const { path } = await other.request({ op: 'scope', parent, prefix: PREFIX });
  if (path === undefined) throw new Error('Expected the path of a scoped folder.');
  writeFileSync(join(path, 'result.txt'), 'conversation content');

  expect(inspectProcessScopedDirectories(parent, PREFIX)).toMatchObject([
    { path, holder: { owner: { pid: other.pid }, self: false, liveness: 'alive' } },
  ]);
  expect(sweepStaleProcessScopedDirectories(parent, PREFIX)).toEqual([]);

  await other.kill();
  expect(inspectProcessScopedDirectories(parent, PREFIX)).toMatchObject([
    { path, holder: { owner: { pid: other.pid }, self: false, liveness: 'gone' } },
  ]);
  expect(sweepStaleProcessScopedDirectories(parent, PREFIX)).toEqual([basename(path)]);
  expect(existsSync(path)).toBe(false);
});

it('leaves alone what it did not make', () => {
  const parent = parentFolder();
  mkdirSync(parent, { recursive: true });
  const ownerless = join(parent, 'spill-105-none00');
  mkdirSync(ownerless);
  writeFileSync(join(ownerless, 'result.txt'), 'kept');
  mkdirSync(join(parent, 'spill-notapid-abc123'));
  mkdirSync(join(parent, 'other-106-abc123'));
  writeFileSync(join(parent, 'spill-107-file00'), 'a file');
  leaveProcessScopedDirectory(parent, 'spill.', { pid: 108 }, 'dot000');

  // A folder without an owner marker has an owner nobody can read: it is listed, and kept.
  expect(inspectProcessScopedDirectories(parent, PREFIX)).toEqual([
    { name: 'spill-105-none00', path: ownerless, holder: { self: false, liveness: 'unknown' } },
  ]);
  expect(sweepStaleProcessScopedDirectories(parent, PREFIX)).toEqual([]);
  expect(readdirSync(parent).sort()).toEqual([
    'other-106-abc123',
    'spill-105-none00',
    'spill-107-file00',
    'spill-notapid-abc123',
    'spill.108-dot000',
  ]);
  // A prefix is taken literally, not as a pattern.
  expect(sweepStaleProcessScopedDirectories(parent, 'spill.')).toEqual(['spill.108-dot000']);
  expect(sweepStaleProcessScopedDirectories(join(parent, 'missing'), PREFIX)).toEqual([]);
  expect(inspectProcessScopedDirectories(join(parent, 'missing'), PREFIX)).toEqual([]);
});

it.runIf(process.platform !== 'win32')(
  'does not follow a symbolic link named like a scoped folder (creating one needs a privilege on Windows)',
  () => {
    const parent = parentFolder();
    const target = leaveProcessScopedDirectory(join(parent, 'elsewhere'), PREFIX, { pid: 109 });
    symlinkSync(target, join(parent, 'spill-109-link00'));
    expect(inspectProcessScopedDirectories(parent, PREFIX)).toEqual([]);
    expect(sweepStaleProcessScopedDirectories(parent, PREFIX)).toEqual([]);
    expect(existsSync(join(target, 'content.txt'))).toBe(true);
  },
);
