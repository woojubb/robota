/**
 * Presence: a process that builds a conversation store marks itself under the state root's
 * `presence/` the first time it does, and a migration marks itself before it looks, so whichever comes
 * second sees the first.
 *
 * A presence is a folder its process owns through a marker it keeps locked. The other side is a real
 * folder with a real marker: held through the testing entry it stands in for a process that runs,
 * left there for one that ended, and one case kills a real process that held its own.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { inspectProcessScopedDirectories } from '@robota-sdk/agent-os/node-lock';
import {
  holdProcessScopedDirectory,
  leaveProcessScopedDirectory,
} from '@robota-sdk/agent-os/node-lock/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { runSecureCommand } from '../../secure/secure-command.js';
import { writeProductConversationMode } from '@robota-sdk/agent-local-host';
import { sweepStaleEphemeralState } from '../../startup/ephemeral-state.js';
import { resolveCliRuntimeContext } from '../../startup/product-bootstrap.js';
import {
  MIGRATION_RUNNING_MESSAGE,
  ProductMigrationRunningError,
  declareProductProcessMode,
  listProductPresence,
  writeProductMigrationMarker,
} from '../process-presence.js';
import {
  createProductPromptHistoryFile,
  createProductToolResultSpillStore,
  createProductUserSessionStore,
} from '../session-stores.js';

import type { ICliRuntimeContext } from '../runtime-context.js';

const posixOnly = process.platform === 'win32';
const OWNER_MARKER = '.owner.json';
/** A record of another machine: nobody holds its lock here, and its lock would not be seen here. */
const ANOTHER_MACHINE = { hostname: 'another-machine.example', bootId: 'another-boot' };

let home: string;
let runtime: ICliRuntimeContext;
let folders = 0;
const children: ChildProcess[] = [];
const heldElsewhere: { abandon(): void }[] = [];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'process-presence-')));
  runtime = createTestProductRuntime('test-product', { HOME: home });
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const held of heldElsewhere.splice(0)) held.abandon();
  for (const child of children.splice(0)) child.kill('SIGKILL');
  rmSync(home, { recursive: true, force: true });
});

const presenceDirectory = (): string => runtime.layout.userPaths.presence;
const entries = (prefix: string): string[] =>
  existsSync(presenceDirectory())
    ? readdirSync(presenceDirectory()).filter((name) => name.startsWith(prefix))
    : [];

/** A folder name suffix of its own for each folder a test leaves. */
const nextSuffix = (): string => `t${String((folders += 1)).padStart(5, '0')}`;

function withMode(directory: string, mode?: string): string {
  rmSync(join(directory, 'content.txt'));
  if (mode !== undefined) writeFileSync(join(directory, 'mode'), mode);
  return directory;
}

/** The presence (or marker, with `migration-`) of another process that runs. */
function holdPresence(prefix: string, mode?: string): string {
  const held = holdProcessScopedDirectory(presenceDirectory(), prefix, {}, nextSuffix());
  heldElsewhere.push(held);
  return withMode(held.path, mode);
}

/**
 * The presence (or marker) a process left that nobody holds: of a process that ended by default, of
 * another machine or filesystem with `fields`.
 */
function leavePresence(
  prefix: string,
  mode?: string,
  fields: Parameters<typeof leaveProcessScopedDirectory>[2] = {},
): string {
  return withMode(
    leaveProcessScopedDirectory(presenceDirectory(), prefix, fields, nextSuffix()),
    mode,
  );
}

/** Stops the clock the owner marker window is judged by, so no pause ages a folder. */
function freezeClock(): void {
  vi.spyOn(Date, 'now').mockReturnValue(Date.now());
}

/** A presence (or marker) as a crash between creating it and publishing its marker left it, `ageMs` ago. */
function leaveOwnerless(prefix: string, suffix: string, ageMs: number): string {
  const directory = join(presenceDirectory(), `${prefix}4194305-${suffix}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const at = new Date(Date.now() - ageMs);
  utimesSync(directory, at, at);
  return directory;
}

/** A real process that owns a presence of its own until it is killed; resolves to the folder. */
async function presenceOfRealProcess(
  prefix: string,
): Promise<{ child: ChildProcess; path: string }> {
  const script = [
    "import { createProcessScopedDirectory } from '@robota-sdk/agent-os/node-lock';",
    'const folder = createProcessScopedDirectory(process.argv[1], process.argv[2]);',
    "process.stdout.write(folder.path + '\\n');",
    'setInterval(() => {}, 1000);',
  ].join('\n');
  const child = spawn(
    process.execPath,
    ['--input-type=module', '-e', script, presenceDirectory(), prefix],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  children.push(child);
  const path = await new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout!.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (out.includes('\n')) resolve(out.trim());
    });
    child.once('exit', (code) => reject(new Error(`the owning process ended early (${code})`)));
  });
  return { child, path };
}

describe.skipIf(posixOnly)('presence at store construction', () => {
  it('keeps secure mode on when another process still owns a conversation store', async () => {
    writeProductConversationMode(runtime.layout.userRoot, 'plain', 'preparing');
    writeProductConversationMode(runtime.layout.userRoot, 'preparing', 'secure');
    holdPresence('process-', 'interactive');
    const selected = resolveCliRuntimeContext({
      productConfig: runtime.config,
      environment: runtime.environment,
    });
    const errors: string[] = [];

    const code = await runSecureCommand(['disable'], {
      productRuntime: selected,
      stdinIsTTY: true,
      confirm: async () => 'yes',
      stdout: () => {},
      stderr: (message) => errors.push(message),
    });

    expect(code).toBe(1);
    expect(errors.join('')).toContain('remain active or uncertain');
    expect(
      resolveCliRuntimeContext({
        productConfig: runtime.config,
        environment: runtime.environment,
      }).conversationMode,
    ).toBe('secure');
  });

  it('is created at the first store construction, once, naming this process', () => {
    createProductUserSessionStore(runtime);
    createProductPromptHistoryFile(runtime);
    createProductToolResultSpillStore(runtime);

    const [name, ...others] = entries('process-');
    expect(others).toEqual([]);
    expect(name).toMatch(new RegExp(`^process-${process.pid}-[A-Za-z0-9]{6}$`));
    const directory = join(presenceDirectory(), name as string);
    const owner = JSON.parse(readFileSync(join(directory, OWNER_MARKER), 'utf8')) as {
      pid: number;
      device: string;
    };
    expect(owner.pid).toBe(process.pid);
    expect(owner.device).toMatch(/\S/u);
    expect(readFileSync(join(directory, 'mode'), 'utf8')).toBe('command');
    expect(readdirSync(directory).sort()).toEqual([OWNER_MARKER, 'mode']);
    // The marker is this process's own, held for as long as it runs.
    expect(
      inspectProcessScopedDirectories(presenceDirectory(), 'process-').map((entry) => entry.holder),
    ).toEqual([expect.objectContaining({ self: true, liveness: 'alive' })]);
  });

  it('is not created by a command that builds no store', async () => {
    const code = await runSecureCommand(['status'], {
      productRuntime: runtime,
      stdout: () => {},
      stderr: () => {},
    });

    expect(code).toBe(0);
    expect(existsSync(presenceDirectory())).toBe(false);
  });

  it('names the mode the process declares, even when a store came first', () => {
    createProductUserSessionStore(runtime);
    declareProductProcessMode(runtime, 'print');

    const [name] = entries('process-');
    expect(readFileSync(join(presenceDirectory(), name as string, 'mode'), 'utf8')).toBe('print');
  });

  it('refuses a store when its process presence cannot be created', () => {
    mkdirSync(runtime.layout.userRoot, { recursive: true });
    writeFileSync(presenceDirectory(), 'not a directory');
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    expect(() => createProductUserSessionStore(runtime)).toThrow(/could not mark this process/i);
    expect(() => createProductPromptHistoryFile(runtime)).toThrow(/could not mark this process/i);

    const notices = stderr.mock.calls.flat().join('');
    expect(notices).toMatch(/^Could not mark this process in .*presence \(E[A-Z]+\): a migration/u);
    expect(notices.split('Could not mark').length - 1).toBe(1);
    expect(existsSync(runtime.layout.userPaths.sessions)).toBe(false);
  });

  it('refuses to open stores while a migration is running, and takes its presence back', () => {
    const migration = holdPresence('migration-');

    expect(() => createProductUserSessionStore(runtime)).toThrow(ProductMigrationRunningError);
    expect(() => createProductPromptHistoryFile(runtime)).toThrow(MIGRATION_RUNNING_MESSAGE);

    expect(entries('process-')).toEqual([]);
    expect(existsSync(migration)).toBe(true);
  });

  it('opens stores past the marker of a migration that is gone', () => {
    leavePresence('migration-');

    expect(() => createProductUserSessionStore(runtime)).not.toThrow();
    expect(entries('process-')).toHaveLength(1);
  });

  it('opens stores the moment a migration that held its marker was killed', async () => {
    const migration = await presenceOfRealProcess('migration-');
    expect(() => createProductUserSessionStore(runtime)).toThrow(MIGRATION_RUNNING_MESSAGE);

    const ended = once(migration.child, 'exit');
    migration.child.kill('SIGKILL');
    await ended;

    expect(() => createProductUserSessionStore(runtime)).not.toThrow();
    expect(entries('process-')).toHaveLength(1);
  });

  it.each([
    ['another machine', ANOTHER_MACHINE],
    ['this machine through another filesystem', { device: 'another-device' }],
  ])(
    'refuses to open stores past a migration marker of %s, whose lock cannot be seen from here',
    (_where, fields) => {
      const marker = leavePresence('migration-', undefined, fields);

      expect(() => createProductUserSessionStore(runtime)).toThrow(ProductMigrationRunningError);
      expect(() => createProductPromptHistoryFile(runtime)).toThrow(marker);
      expect(entries('process-')).toEqual([]);
    },
  );

  it('opens stores while a compaction runs, since only a migration holds them', () => {
    holdPresence('migration-', 'secure compact');

    expect(() => createProductUserSessionStore(runtime)).not.toThrow();
    expect(entries('process-')).toHaveLength(1);
  });

  it('passes, and the startup sweep removes, a marker folder its marker never reached once its creation is long past', () => {
    freezeClock();
    const crashed = leaveOwnerless('migration-', 'CrAsh1', 10 * 60 * 1000);
    const creating = leaveOwnerless('migration-', 'N0wN0w', 0);

    expect(() => createProductUserSessionStore(runtime)).toThrow(creating);
    rmSync(creating, { recursive: true, force: true });
    expect(() => createProductUserSessionStore(runtime)).not.toThrow();

    sweepStaleEphemeralState(runtime);
    expect(existsSync(crashed)).toBe(false);
  });

  it('is never swept while its process runs, at startup or by a migration, whatever its marker names', () => {
    const running = holdPresence('process-', 'print');
    // Its marker names another machine, and its lock is held all the same: alive means locked.
    const held = holdProcessScopedDirectory(
      presenceDirectory(),
      'process-',
      ANOTHER_MACHINE,
      nextSuffix(),
    );
    heldElsewhere.push(held);

    sweepStaleEphemeralState(runtime);
    const marker = writeProductMigrationMarker(runtime);
    const others = marker.others();
    marker.release();

    expect(existsSync(running)).toBe(true);
    expect(existsSync(held.path)).toBe(true);
    expect(others.map((entry) => entry.liveness)).toEqual(['alive', 'alive']);
  });

  it('is swept at startup once its process is gone, with gone migration markers', () => {
    const goneProcess = leavePresence('process-', 'print');
    const goneMigration = leavePresence('migration-');
    const earlierBoot = leavePresence('process-', 'serve', { bootId: 'an-earlier-boot' });
    const otherMachine = leavePresence('process-', undefined, ANOTHER_MACHINE);

    sweepStaleEphemeralState(runtime);

    expect(existsSync(goneProcess)).toBe(false);
    expect(existsSync(goneMigration)).toBe(false);
    // Nothing of this machine survives a restart: a marker of an earlier boot is nobody's.
    expect(existsSync(earlierBoot)).toBe(false);
    expect(existsSync(otherMachine)).toBe(true);
  });
});

describe.skipIf(posixOnly)('a migration marker', () => {
  it('is written before anything is looked at, and lists every other process alive or unknown', () => {
    const live = holdPresence('process-', 'interactive');
    const otherMachine = leavePresence('process-', undefined, ANOTHER_MACHINE);
    const gone = leavePresence('process-', 'serve');

    const marker = writeProductMigrationMarker(runtime);
    const others = marker.others();

    expect(entries('migration-')).toEqual([marker.directory.split(/[\\/]/u).pop()]);
    expect(
      others.map(({ path, kind, liveness, mode }) => ({ path, kind, liveness, mode })),
    ).toEqual(
      expect.arrayContaining([
        { path: live, kind: 'process', liveness: 'alive', mode: 'interactive' },
        { path: otherMachine, kind: 'process', liveness: 'unknown', mode: 'mode not recorded' },
      ]),
    );
    expect(others).toHaveLength(2);
    expect(others.find((entry) => entry.path === live)?.unknownBecause).toBeUndefined();
    expect(others.find((entry) => entry.path === otherMachine)?.unknownBecause).toBe(
      'lock-elsewhere',
    );
    expect(existsSync(gone)).toBe(false);
    marker.release();
    expect(entries('migration-')).toEqual([]);
  });

  it('names a presence whose lock it cannot see by the host and pid its marker states', () => {
    const elsewhere = leavePresence('process-', undefined, { ...ANOTHER_MACHINE, pid: 4343 });
    // This kernel, reached through another mount: the marker says where its lock is, and it is not here.
    const otherMount = leavePresence('process-', undefined, { device: 'another-device' });
    const unreadable = leaveOwnerless('process-', 'N0rec0', 0);
    writeFileSync(join(unreadable, OWNER_MARKER), JSON.stringify({ pid: 4444, startTime: 'then' }));

    const marker = writeProductMigrationMarker(runtime);
    const others = marker.others();
    marker.release();

    expect(others.find((entry) => entry.path === elsewhere)).toMatchObject({
      liveness: 'unknown',
      unknownBecause: 'lock-elsewhere',
      ownerHostname: 'another-machine.example',
      pid: 4343,
    });
    expect(others.find((entry) => entry.path === otherMount)).toMatchObject({
      liveness: 'unknown',
      unknownBecause: 'lock-elsewhere',
    });
    // A record this build cannot read, as an earlier one wrote it, names nobody and is never swept.
    const unread = others.find((entry) => entry.path === unreadable);
    expect(unread).toMatchObject({ liveness: 'unknown', unknownBecause: 'no-owner-record' });
    expect(unread?.pid).toBeUndefined();
    expect(existsSync(unreadable)).toBe(true);
  });

  it('sees another migration, which in turn sees this one: both refuse', () => {
    const other = holdPresence('migration-');

    const marker = writeProductMigrationMarker(runtime);

    expect(marker.others()).toEqual([
      expect.objectContaining({
        path: other,
        kind: 'migration',
        liveness: 'alive',
        mode: 'secure migrate',
      }),
    ]);
    // What the other migration finds when it looks: this marker, alive.
    expect(
      inspectProcessScopedDirectories(presenceDirectory(), 'migration-').find(
        (entry) => entry.path === marker.directory,
      )?.holder.liveness,
    ).toBe('alive');
    marker.release();
  });

  it('passes over, and sweeps, a presence folder its marker never reached once its creation is long past', () => {
    freezeClock();
    const crashed = leaveOwnerless('process-', 'CrAsh2', 10 * 60 * 1000);
    const creating = leaveOwnerless('process-', 'N0wN0w', 0);
    const marker = writeProductMigrationMarker(runtime);

    expect(marker.others()).toEqual([
      expect.objectContaining({
        path: creating,
        liveness: 'unknown',
        unknownBecause: 'no-owner-record',
      }),
    ]);
    expect(existsSync(crashed)).toBe(false);
    marker.release();
  });

  it('is never listed among the others by the process that wrote it, and a read-only listing sweeps nothing', () => {
    const gone = leavePresence('process-');
    const marker = writeProductMigrationMarker(runtime);

    expect(listProductPresence(runtime, { sweep: false })).toEqual([]);
    expect(existsSync(gone)).toBe(true);
    marker.release();
  });
});
