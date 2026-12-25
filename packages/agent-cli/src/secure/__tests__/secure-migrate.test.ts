/**
 * `secure migrate [--dry-run]` and `secure compact`, driven as a person at a terminal would:
 * a scripted secret terminal for the passphrase and a scripted answer to the plan. Secure mode is
 * turned on through the predicate's own seam for legacy migration tests; real
 * child processes stand in for the other product processes a migration must see.
 */
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { inspectProcessScopedDirectories } from '@robota-sdk/agent-os/node-lock';
import {
  holdProcessScopedDirectory,
  leaveProcessScopedDirectory,
} from '@robota-sdk/agent-os/node-lock/testing';
import { createNodeWorkspaceTrustService } from '@robota-sdk/agent-framework/node';
import {
  createKeyring,
  fingerprint,
  getSealingPublicKey,
  openArtifactKey,
  serializeKeyring,
  type IKeyring,
} from '@robota-sdk/agent-keyring';
import { NodePromptHistoryFile, NodeSessionStore } from '@robota-sdk/agent-session/node';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { approveTestWorkspace } from '../../__tests__/helpers/approve-test-workspace.js';
import { startTestBroker } from '../../__tests__/helpers/test-workspace-root-broker.js';
import { resolveCliRuntimeContext } from '../../startup/product-bootstrap.js';
import { compactProductPromptHistory } from '../../product/session-stores.js';
import { overrideProductSecureMode } from '../../product/session-sealing.js';
import { KeyHolderArtifactSealer } from '@robota-sdk/agent-local-host';
import { KeyHolder } from '@robota-sdk/agent-local-host';
import {
  createKeyringFileStore,
  workspaceRootBrokerEndpoint,
  writeProductConversationMode,
} from '@robota-sdk/agent-local-host';
import {
  SECURE_MODE_OFF,
  SECURE_USAGE,
  runSecureCommand,
  type ISecureCommandOptions,
} from '../secure-command.js';
import {
  EXIT_INCOMPLETE,
  MACOS_DURABILITY_CAVEAT,
  MIGRATION_CAVEAT,
  createMigrationSteps,
  type IMigrationStep,
} from '../secure-migrate.js';
import {
  FIXTURE_PASSPHRASE,
  OTHER_PASSPHRASE,
  fixtureKeyring,
  scriptedSecureTerminal,
  withSwappedSealingKey,
  type IScriptedPerson,
  type IScriptedSecureTerminal,
} from './helpers.js';

import type { IPromptHistoryEntry } from '@robota-sdk/agent-interface/session';
import type { ICliRuntimeContext } from '../../product/runtime-context.js';

// A crashed write's temp owner: never this worker's pid, which the store sweep treats as its own.
const OTHER_PID = process.pid + 1;

vi.mock('@robota-sdk/agent-keyring', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@robota-sdk/agent-keyring')>();
  return { ...actual, openArtifactKey: vi.fn(actual.openArtifactKey) };
});

vi.mock('../../product/session-stores.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../product/session-stores.js')>();
  return { ...actual, compactProductPromptHistory: vi.fn(actual.compactProductPromptHistory) };
});

const keyOpenings = vi.mocked(openArtifactKey);
const compactions = vi.mocked(compactProductPromptHistory);
const CANARY = 'CANARY-6f1e-typed-before-secure-mode';
// Secure conversations are unavailable on Windows, so the commands that seal them refuse there.
const describeSealing = describe.skipIf(process.platform === 'win32');

let home: string;
let runtime: ICliRuntimeContext;
let log: Array<readonly ['out' | 'err', string]>;
/** The presences and markers held as processes that run hold theirs, until a test ends them. */
const running: { abandon(): void }[] = [];
let folders = 0;
let broker: Awaited<ReturnType<typeof startTestBroker>> | undefined;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'secure-migrate-')));
  mkdirSync(join(home, 'shared-tmp'));
  runtime = createTestProductRuntime('test-product', { HOME: home });
  overrideProductSecureMode(runtime, true);
  log = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  keyOpenings.mockClear();
  compactions.mockClear();
  endRunningProcesses();
  await broker?.close();
  broker = undefined;
  if (process.platform !== 'win32')
    rmSync(dirname(workspaceRootBrokerEndpoint(runtime.layout.userRoot)), {
      recursive: true,
      force: true,
    });
  rmSync(home, { recursive: true, force: true });
});

const out = (): string =>
  log
    .filter(([stream]) => stream === 'out')
    .map(([, text]) => text)
    .join('');
const err = (): string =>
  log
    .filter(([stream]) => stream === 'err')
    .map(([, text]) => text)
    .join('');
const historyPath = (): string => runtime.layout.userPaths.history;
const presence = (): string => runtime.layout.userPaths.presence;
const markers = (): string[] =>
  existsSync(presence())
    ? readdirSync(presence()).filter((name) => name.startsWith('migration-'))
    : [];

function fileStore(
  durability?: Parameters<typeof createKeyringFileStore>[0]['durability'],
): ReturnType<typeof createKeyringFileStore> {
  return createKeyringFileStore({
    path: runtime.layout.userPaths.keyring,
    root: runtime.layout.userRoot,
    ...(durability === undefined ? {} : { durability }),
  });
}

function writeKeyringFile(keyring: IKeyring): void {
  mkdirSync(runtime.layout.userPaths.secure, { recursive: true });
  writeFileSync(runtime.layout.userPaths.keyring, serializeKeyring(keyring), { mode: 0o600 });
}

async function installFixtureKeyring(): Promise<IKeyring> {
  const { keyring } = await fixtureKeyring();
  writeKeyringFile(keyring);
  return keyring;
}

/** Runs `secure <args>` as a person at a terminal would, answering the plan with `answer`. */
async function secure(
  args: readonly string[],
  answer: string | undefined = undefined,
  person: IScriptedPerson = { passphrase: FIXTURE_PASSPHRASE },
  overrides: Partial<ISecureCommandOptions> = {},
): Promise<{ code: number; terminal: IScriptedSecureTerminal; questions: string[] }> {
  const terminal = scriptedSecureTerminal(person);
  const questions: string[] = [];
  const code = await runSecureCommand(args, {
    productRuntime: runtime,
    stdout: (text) => log.push(['out', text]),
    stderr: (text) => log.push(['err', text]),
    stdinIsTTY: true,
    stdoutIsTTY: true,
    openTerminal: () => terminal.session,
    confirm: async (question) => {
      questions.push(question);
      if (answer === undefined) throw new Error(`nothing to answer to: ${question}`);
      return answer;
    },
    // The leftovers step looks in a temporary directory of the test's own, never the shared one.
    migrationSteps: createMigrationSteps({ temporaryDirectory: join(home, 'shared-tmp') }),
    ...overrides,
  });
  return { code, terminal, questions };
}

function entry(index: number): IPromptHistoryEntry {
  return {
    at: `2026-11-03T00:${String(index).padStart(2, '0')}:00.000Z`,
    sessionId: `s${index}`,
    project: '/work',
    text: `${CANARY} ${index}`,
  };
}

/**
 * A history as earlier runs left it: plain lines from before secure mode, then sealed lines from three
 * writer epochs (three processes that never unlocked, each sealing to the key the file holds).
 */
function seedHistory(): string[] {
  mkdirSync(runtime.layout.userRoot, { recursive: true });
  writeFileSync(historyPath(), `${JSON.stringify(entry(1))}\n${JSON.stringify(entry(2))}\n`, {
    mode: 0o600,
  });
  for (const index of [3, 4, 5]) {
    const writer = new KeyHolderArtifactSealer(new KeyHolder({ store: fileStore() }));
    new NodePromptHistoryFile(historyPath(), { sealing: { sealer: writer } }).append(entry(index));
    writer.dispose();
  }
  return [1, 2, 3, 4, 5].map((index) => entry(index).text);
}

/** The history read back by a newly unlocked process, and how many data keys that cost. */
async function readBack(path = historyPath()): Promise<{ texts: string[]; keyOpenings: number }> {
  const holder = new KeyHolder({ store: fileStore(), policy: { idleMs: 0 } });
  await holder.unlock({ type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
  const sealer = new KeyHolderArtifactSealer(holder);
  keyOpenings.mockClear();
  const texts: string[] = [];
  const file = new NodePromptHistoryFile(path, { sealing: { sealer } });
  for await (const block of file.read({ signal: new AbortController().signal })) {
    expect(block.skippedLines).toBe(0);
    texts.push(...block.entries.map((item) => item.text));
  }
  const openings = keyOpenings.mock.calls.length;
  sealer.dispose();
  holder.lock('explicit');
  return { texts: texts.reverse(), keyOpenings: openings };
}

/** Every entry under `home` with its size, modification time and mode bits, links not followed. */
function tree(): string[] {
  const listing: string[] = [];
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const stat = lstatSync(path);
      listing.push(`${path} ${stat.size} ${stat.mtimeMs} ${(stat.mode & 0o7777).toString(8)}`);
      if (stat.isDirectory()) walk(path);
    }
  };
  walk(home);
  return listing;
}

function age(path: string, milliseconds: number): void {
  const at = new Date(Date.now() - milliseconds);
  utimesSync(path, at, at);
}

type TOwnerFields = NonNullable<Parameters<typeof leaveProcessScopedDirectory>[2]>;
/** A process that runs: its marker is held. The pid is what the marker names, for messages only. */
interface IRunningOwner {
  readonly runs: true;
  readonly pid: number;
}
/** Whose presence a test leaves: a process that runs, or what a marker nobody holds states. */
type TOwner = IRunningOwner | TOwnerFields;

/** A process that ended on this machine: nobody holds its marker, where its lock would be seen. */
const ENDED: TOwnerFields = {};
/** A process of another machine: nobody holds its marker here, and its lock would not be seen here. */
const ELSEWHERE: TOwnerFields = {
  pid: 4242,
  hostname: 'another-machine.example',
  bootId: 'another-boot',
};
const WHY_ELSEWHERE = 'may be running on another machine, or through another mount of this one';

/** Ends every process a test left running, as a kill does: its markers stay, and nobody holds them. */
function endRunningProcesses(): void {
  for (const held of running.splice(0)) held.abandon();
}

/** A git worktree under home holding plain project state, trusted, with its trust store left at 0644. */
async function trustedProject(): Promise<string> {
  const root = join(home, 'project');
  mkdirSync(root);
  execFileSync('git', ['init', '-q', root], { stdio: 'ignore' });
  const sessions = join(root, runtime.layout.projectStateDirectories.sessions);
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, 'project_one.json'), `{"note":"${CANARY}"}`);
  await createNodeWorkspaceTrustService(
    runtime.layout.userPaths.workspaceTrust,
    runtime.layout.projectStateDirectories,
  ).grant(root);
  const endpoint = workspaceRootBrokerEndpoint(runtime.layout.userRoot);
  const brokerDirectory =
    process.platform === 'win32' ? join(runtime.layout.userRoot, 'root-broker') : dirname(endpoint);
  mkdirSync(brokerDirectory, { recursive: true, mode: 0o700 });
  broker = await startTestBroker(
    endpoint,
    brokerDirectory,
    runtime.layout.userPaths.workspaceTrust,
  );
  if ((await approveTestWorkspace(root, runtime)) !== 0)
    throw new Error('live project approval failed');
  return root;
}

/**
 * Everything a state root holds that a migration plans for: the history, a plain record and a crashed
 * write's temp file, a subagent transcript, a trust store an older build left group-readable with a
 * grant, a kept-aside hand-off, a gone process's presence and scratch, and an old `/editor` buffer.
 */
async function seedEverything(): Promise<void> {
  seedHistory();
  const sessions = runtime.layout.userPaths.sessions;
  new NodeSessionStore(sessions, { sealing: 'plain' }).save({
    id: 'user_saved',
    cwd: join(home, 'project'),
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    messages: [],
  });
  writeFileSync(join(sessions, `user_saved.json.${OTHER_PID}.tmp`), CANARY);
  age(join(sessions, `user_saved.json.${OTHER_PID}.tmp`), 10 * 60 * 1000);
  const subagents = join(runtime.config.storage.logRoot, 'user_saved', 'subagents');
  mkdirSync(subagents, { recursive: true });
  writeFileSync(join(subagents, 'task_1.jsonl'), `{"note":"${CANARY}"}\n`);
  await trustedProject();
  chmodSync(runtime.layout.userPaths.workspaceTrust, 0o644);
  const aside = join(runtime.layout.userRoot, 'handoff', 'device_1');
  mkdirSync(aside, { recursive: true });
  writeFileSync(join(aside, 'h-1.json'), CANARY);
  leavePresence('process-', ENDED, 'print');
  leaveProcessScopedDirectory(runtime.layout.userPaths.spill, 'agent-tool-results-');
  const editor = join(home, 'shared-tmp', 'test-product-editor-AbC123');
  mkdirSync(editor, { recursive: true });
  writeFileSync(join(editor, 'buffer.md'), CANARY);
  age(join(editor, 'buffer.md'), 2 * 24 * 60 * 60 * 1000);
  age(editor, 2 * 24 * 60 * 60 * 1000);
}

/** Another process that runs. */
function liveProcess(): IRunningOwner {
  return { runs: true, pid: 5000 + (folders += 1) };
}

/** A presence (or marker, with `migration-`) as `owner` keeps or left it. */
function leavePresence(prefix: string, owner: TOwner, mode?: string): string {
  const suffix = `t${String((folders += 1)).padStart(5, '0')}`;
  let directory: string;
  if ('runs' in owner) {
    const held = holdProcessScopedDirectory(presence(), prefix, { pid: owner.pid }, suffix);
    running.push(held);
    directory = held.path;
  } else {
    directory = leaveProcessScopedDirectory(presence(), prefix, owner, suffix);
  }
  rmSync(join(directory, 'content.txt'));
  if (mode !== undefined) writeFileSync(join(directory, 'mode'), mode);
  return directory;
}

/** `pid N on HOST (words)`, whatever host name a marker of this machine states. */
const described = (pid: number, words: string): RegExp =>
  new RegExp(`pid ${pid}(?: on \\S+)? \\(${words.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\)`, 'u');

const normalized = (text: string): string => text.replace(/\s+/gu, ' ');

describe('secure migrate and secure compact while secure mode is off', () => {
  it.each([[['migrate']], [['migrate', '--dry-run']], [['compact']]])(
    'secure %j refuses with a fixed message before any terminal, and writes nothing',
    async (args) => {
      overrideProductSecureMode(runtime, false);
      await installFixtureKeyring();
      seedHistory();
      const before = tree();
      const openTerminal = vi.fn();

      const { code } = await secure(args, 'y', {}, { openTerminal });

      expect(code).toBe(1);
      expect(err()).toBe(SECURE_MODE_OFF('test-product', args[0] as 'migrate' | 'compact'));
      expect(out()).toBe('');
      expect(openTerminal).not.toHaveBeenCalled();
      expect(tree()).toEqual(before);
    },
  );

  it('are left out of the usage, which lists only what can run', () => {
    expect(SECURE_USAGE('test-product')).not.toMatch(/migrate|compact/);
  });

  it('setup stops saying secure mode is off once it is on', async () => {
    const answers = { newPassphrase: 'a long enough new passphrase' };
    overrideProductSecureMode(runtime, false);
    await secure(['setup'], undefined, answers);
    expect(out()).toContain('Secure mode is not turned on for sessions yet.');

    rmSync(runtime.layout.userPaths.secure, { recursive: true, force: true });
    log = [];
    overrideProductSecureMode(runtime, true);
    await secure(['setup'], undefined, answers);
    expect(out()).toContain('This only created the keyring.');
    expect(out()).not.toContain('Secure mode is not turned on');
  });
});

describeSealing('secure migrate', () => {
  it('refuses activation before leaving plain mode when managed journals remain', async () => {
    await installFixtureKeyring();
    const journals = join(runtime.layout.userPaths.sessions, 'journals');
    const managed = join(journals, 'managed-session', '657865637574696f6e.jsonl');
    const native = join(
      journals,
      'native-session',
      'native',
      'connection',
      'route',
      'config',
      'projects',
      'workspace',
      'native.jsonl',
    );
    for (const artifact of [managed, native]) {
      mkdirSync(dirname(artifact), { recursive: true });
      writeFileSync(artifact, CANARY);
    }
    const scaffold = join(
      journals,
      'empty-session',
      'native',
      '4459df06-a299-4877-954a-fd09aeb36a31',
    );
    mkdirSync(scaffold, { mode: 0o700, recursive: true });
    const current = () =>
      resolveCliRuntimeContext({
        productConfig: runtime.config,
        environment: runtime.environment,
      });

    const { code, questions } = await secure(['enable'], undefined, undefined, {
      productRuntime: current(),
    });

    expect(code).toBe(EXIT_INCOMPLETE);
    expect(questions).toHaveLength(0);
    expect(current().conversationMode).toBe('plain');
    expect(err()).toContain(join(journals, 'managed-session'));
    expect(err()).toContain(join(journals, 'native-session'));
    expect(err()).not.toContain('empty-session');
    expect(err()).not.toContain(CANARY);
    expect(readFileSync(managed, 'utf8')).toBe(CANARY);
    expect(readFileSync(native, 'utf8')).toBe(CANARY);

    // The owner removed the data they reviewed. A failed native launch's empty scaffold can stay.
    rmSync(join(journals, 'managed-session'), { recursive: true });
    rmSync(join(journals, 'native-session'), { recursive: true });
    expect(
      (
        await secure(['enable'], 'y', undefined, {
          productRuntime: current(),
          interactive: false,
        })
      ).code,
    ).toBe(0);
    expect(current().conversationMode).toBe('secure');
    expect(readdirSync(scaffold)).toEqual([]);
  });

  it.each([true, false])(
    'preserves legacy managed data during secure migrate, dry run %s',
    async (dryRun) => {
      await installFixtureKeyring();
      const legacy = join(
        runtime.layout.userPaths.sessions,
        'journals',
        'legacy-session',
        'native',
      );
      mkdirSync(legacy, { recursive: true });
      const transcript = join(legacy, 'transcript');
      writeFileSync(transcript, CANARY);
      writeProductConversationMode(runtime.layout.userRoot, 'plain', 'secure');
      const sealed = resolveCliRuntimeContext({
        productConfig: runtime.config,
        environment: runtime.environment,
      });

      const { code } = await secure(
        dryRun ? ['migrate', '--dry-run'] : ['migrate'],
        'y',
        undefined,
        {
          productRuntime: sealed,
        },
      );

      expect(code).toBe(EXIT_INCOMPLETE);
      expect(out()).toContain(dirname(legacy));
      expect(out()).not.toContain(CANARY);
      expect(readFileSync(transcript, 'utf8')).toBe(CANARY);
    },
  );

  it('refuses a linked legacy journal boundary and preserves its target', async () => {
    await installFixtureKeyring();
    const sessions = runtime.layout.userPaths.sessions;
    const external = join(home, 'other-state');
    mkdirSync(sessions, { recursive: true });
    mkdirSync(external);
    writeFileSync(join(external, 'external-marker'), CANARY);
    const journals = join(sessions, 'journals');
    symlinkSync(external, journals, 'dir');

    const { code } = await secure(['enable']);

    expect(code).toBe(EXIT_INCOMPLETE);
    expect(err()).toContain(journals);
    expect(err()).not.toContain('external-marker');
    expect(readFileSync(join(external, 'external-marker'), 'utf8')).toBe(CANARY);
    expect(lstatSync(journals).isSymbolicLink()).toBe(true);
  });

  it('keeps activation incomplete while an unattributed SDK spill can contain plaintext', async () => {
    await installFixtureKeyring();
    const spill = join(home, 'shared-tmp', 'agent-tool-results-XyZ987');
    mkdirSync(spill);
    writeFileSync(join(spill, 'result.json'), CANARY);

    const { code } = await secure(['enable'], 'y', undefined, { interactive: false });

    expect(code, out()).toBe(EXIT_INCOMPLETE);
    expect(
      resolveCliRuntimeContext({
        productConfig: runtime.config,
        environment: runtime.environment,
      }).conversationMode,
    ).toBe('preparing');
    expect(out()).toContain(spill);
    expect(readFileSync(join(spill, 'result.json'), 'utf8')).toBe(CANARY);
  });

  it('enables by importing sealed history and merges a later plain interval without duplicate prompts', async () => {
    await installFixtureKeyring();
    const texts = seedHistory();
    const archive = join(runtime.layout.userRoot, 'secure-v1', 'history.jsonl');

    const first = await secure(['enable'], 'y', undefined, { interactive: false });
    expect(first.code).toBe(0);
    expect(
      resolveCliRuntimeContext({
        productConfig: runtime.config,
        environment: runtime.environment,
      }).conversationMode,
    ).toBe('secure');
    expect((await readBack(archive)).texts).toEqual(texts);
    expect(readFileSync(historyPath(), 'utf8')).not.toContain(CANARY);
    expect(readFileSync(archive, 'utf8')).not.toContain(CANARY);

    const selected = resolveCliRuntimeContext({
      productConfig: runtime.config,
      environment: runtime.environment,
    });
    expect((await secure(['disable'], 'yes', undefined, { productRuntime: selected })).code).toBe(
      0,
    );
    new NodePromptHistoryFile(historyPath(), { sealing: 'plain' }).append(entry(6));

    const second = await secure(['enable'], 'y', undefined, { interactive: false });
    expect(second.code).toBe(0);
    expect((await readBack(archive)).texts).toEqual([...texts, entry(6).text]);
    expect(readFileSync(historyPath(), 'utf8')).not.toContain(CANARY);
    expect(readFileSync(archive, 'utf8')).not.toContain(CANARY);
  });

  it('unlocks, prints the plan and the caveat on stdout, asks, and seals the history under one key', async () => {
    await installFixtureKeyring();
    const texts = seedHistory();
    expect((await readBack()).keyOpenings).toBe(3);
    const locks = vi.spyOn(KeyHolder.prototype, 'lock');

    const { code, terminal, questions } = await secure(['migrate'], 'y');

    expect(code).toBe(0);
    expect(questions).toEqual(['Migrate now? [y/N] ']);
    expect(out()).toContain(
      `Prompt history (${historyPath()}): 5 lines — 2 plain, 3 sealed, 0 that do not open here.`,
    );
    expect(out()).toContain('test-product secure migrate: done');
    expect(out()).toContain(
      `Prompt history (${historyPath()}): 5 entries sealed, one per line, under one key (2 were plain).`,
    );
    // The caveat, word for word, in the plan and again in the summary.
    expect(normalized(out()).split(normalized(MIGRATION_CAVEAT.join(' '))).length - 1).toBe(2);
    expect(MIGRATION_CAVEAT.join(' ')).toBe(
      'Removing plaintext does not erase copies in filesystem snapshots (Time Machine, APFS/btrfs/ZFS snapshots), backups, cloud or dotfile sync, git history, copies already exported (OpenTelemetry content logs, hooks), or blocks an SSD/flash device keeps after deletion. File names, sizes, times and session ids stay visible; migrated payload files keep content-derived names. Processes the migration cannot see (older builds still running) may write plaintext again; quit every product window first. Not touched: curated project memory (`MEMORY.md`, `topics/`, shared through the repository by design), untrusted or non-Linux project roots (listed), peer files, sandbox quarantine, desktop browser drafts, SDK spill directories (listed), other or relocated state roots, earlier copies of the keyring.',
    );
    expect(terminal.everything()).not.toMatch(/Caveat|Prompt history|plan/);
    expect(readFileSync(historyPath(), 'utf8')).not.toContain(CANARY);
    expect(await readBack()).toEqual({ texts, keyOpenings: 1 });
    expect(markers()).toEqual([]);
    expect(locks).toHaveBeenCalledWith('explicit');
  });

  it('needs the keyring unlocked: three wrong passphrases change nothing', async () => {
    await installFixtureKeyring();
    seedHistory();
    const before = readFileSync(historyPath(), 'utf8');

    const { code, questions } = await secure(['migrate'], 'y', { passphrase: OTHER_PASSPHRASE });

    expect(code).toBe(1);
    expect(err()).toContain('The keyring was not unlocked. Nothing was changed.');
    expect(questions).toEqual([]);
    expect(readFileSync(historyPath(), 'utf8')).toBe(before);
    expect(existsSync(presence())).toBe(false);
  });

  it('warns and remains incomplete when a swapped sealing key made stored history unreadable', async () => {
    const keyring = await fixtureKeyring();
    const stranger = await createKeyring({ passphrase: OTHER_PASSPHRASE });
    stranger.unlocked.lock();
    writeKeyringFile(withSwappedSealingKey(keyring.keyring, stranger.keyring));
    seedHistory();

    const { code } = await secure(['migrate'], 'y');

    expect(code, `${out()}\n${err()}`).toBe(4);
    expect(log[0]?.[0]).toBe('err');
    expect(log[0]?.[1]).toMatch(
      /^WARNING: the sealing public key in the keyring file was changed/u,
    );
    expect(err()).toContain(fingerprint(getSealingPublicKey(stranger.keyring)));
    expect(out()).toContain('test-product secure migrate: incomplete');
    expect(out()).toContain('3 that do not open here');
    expect(readFileSync(historyPath(), 'utf8')).not.toContain(CANARY);
  });

  it('warns and exits 4, writing nothing, when the swapped key cannot be repaired', async () => {
    const keyring = await fixtureKeyring();
    const stranger = await createKeyring({ passphrase: OTHER_PASSPHRASE });
    stranger.unlocked.lock();
    writeKeyringFile(withSwappedSealingKey(keyring.keyring, stranger.keyring));
    seedHistory();
    const before = readFileSync(historyPath(), 'utf8');
    const ioError = (): never => {
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    };

    const { code, questions } = await secure(['migrate'], 'y', undefined, {
      store: fileStore({ syncFile: ioError }),
    });

    expect(code).toBe(4);
    expect(err()).toMatch(/WARNING/);
    expect(err()).toMatch(/still holds/);
    expect(questions).toEqual([]);
    expect(readFileSync(historyPath(), 'utf8')).toBe(before);
    expect(existsSync(presence())).toBe(false);
  });

  it('--dry-run unlocks, prints the plan, and writes nothing at all — not even its marker', async () => {
    await installFixtureKeyring();
    seedHistory();
    const before = tree();

    const { code, questions } = await secure(['migrate', '--dry-run']);

    expect(code).toBe(0);
    expect(questions).toEqual([]);
    expect(out()).toContain('test-product secure migrate --dry-run: plan');
    expect(out()).toContain('5 lines — 2 plain, 3 sealed');
    expect(out()).toContain('Dry run: nothing was changed.');
    expect(tree()).toEqual(before);
  });

  it('--dry-run over a fully seeded state root changes no byte, time or mode bit — not even the trust store an older build left readable', async () => {
    await installFixtureKeyring();
    await seedEverything();
    const before = tree();

    const { code } = await secure(['migrate', '--dry-run']);

    expect(code, out() + err()).toBe(process.platform === 'linux' ? 0 : EXIT_INCOMPLETE);
    expect(tree()).toEqual(before);
    expect(statSync(runtime.layout.userPaths.workspaceTrust).mode & 0o777).toBe(0o644);
  });

  it('--dry-run reports incomplete without writing when a plain record cannot be converted', async () => {
    await installFixtureKeyring();
    const sessions = runtime.layout.userPaths.sessions;
    mkdirSync(sessions, { recursive: true });
    const unsafe = join(sessions, 'not an id.json');
    writeFileSync(unsafe, CANARY);
    const before = tree();

    const { code } = await secure(['migrate', '--dry-run']);

    expect(code, out()).toBe(EXIT_INCOMPLETE);
    expect(out()).toContain(`Left as they are, since their names are not session ids: ${unsafe}.`);
    expect(out()).toContain('Migration would remain incomplete. Dry run: nothing was changed.');
    expect(tree()).toEqual(before);
  });

  it('--dry-run says the unlock repaired a swapped sealing key, the one write it made', async () => {
    const keyring = await fixtureKeyring();
    const stranger = await createKeyring({ passphrase: OTHER_PASSPHRASE });
    stranger.unlocked.lock();
    writeKeyringFile(withSwappedSealingKey(keyring.keyring, stranger.keyring));
    seedHistory();

    const { code } = await secure(['migrate', '--dry-run']);

    expect(code).toBe(4);
    expect(out()).toContain('Migration would remain incomplete.');
    expect(out()).not.toContain('Dry run: nothing was changed.');
    expect(out()).toContain(
      'Dry run: nothing else was changed; unlocking repaired the keyring file, as the warning says.',
    );
  });

  it('declines cleanly at anything but yes, and takes its marker away', async () => {
    await installFixtureKeyring();
    seedHistory();
    const before = readFileSync(historyPath(), 'utf8');

    const { code } = await secure(['migrate'], 'n');

    expect(code).toBe(1);
    expect(err()).toBe('Cancelled. Nothing was changed.\n');
    expect(readFileSync(historyPath(), 'utf8')).toBe(before);
    expect(markers()).toEqual([]);
  });

  it('refuses while another product process is alive, naming its pid and mode', async () => {
    await installFixtureKeyring();
    seedHistory();
    const before = readFileSync(historyPath(), 'utf8');
    const other = liveProcess();
    leavePresence('process-', other, 'interactive');

    const { code, questions } = await secure(['migrate'], 'y');

    expect(code).toBe(1);
    expect(err()).toContain(
      'Other test-product Agent processes are using the stored conversations',
    );
    expect(err()).toMatch(described(other.pid, 'interactive'));
    expect(questions).toEqual([]);
    expect(readFileSync(historyPath(), 'utf8')).toBe(before);
    expect(markers()).toEqual([]);
  });

  it('refuses while another migration runs; and while it runs itself, its marker is what another sees', async () => {
    await installFixtureKeyring();
    seedHistory();
    const other = liveProcess();
    const theirs = leavePresence('migration-', other);

    const { code } = await secure(['migrate'], 'y');
    expect(code).toBe(1);
    expect(err()).toMatch(described(other.pid, 'secure migrate'));

    // The other migration was killed: its marker is nobody's from that moment, and is swept.
    endRunningProcesses();
    log = [];
    let seenByAnother: string | undefined;
    const second = await secure(['migrate'], undefined, undefined, {
      confirm: async () => {
        const [mine] = inspectProcessScopedDirectories(presence(), 'migration-');
        seenByAnother = mine?.holder.liveness;
        return 'n';
      },
    });
    expect(existsSync(theirs)).toBe(false);
    expect(second.code).toBe(1);
    expect(seenByAnother).toBe('alive');
  });

  it('lists a process it cannot check, and continues past it only when proceed is typed', async () => {
    await installFixtureKeyring();
    seedHistory();
    const before = readFileSync(historyPath(), 'utf8');
    // A process of another machine, whose lock this one cannot see: neither alive nor gone here.
    leavePresence('process-', ELSEWHERE);

    const declined = await secure(['migrate'], 'y');
    expect(declined.code).toBe(1);
    expect(declined.questions[0]).toMatch(/Type proceed to migrate anyway/u);
    expect(out()).toContain('These processes could not be checked from here');
    expect(out()).toContain(
      `pid 4242 on another-machine.example (mode not recorded; ${WHY_ELSEWHERE})`,
    );
    expect(readFileSync(historyPath(), 'utf8')).toBe(before);

    log = [];
    const proceeded = await secure(['migrate'], 'proceed');
    expect(proceeded.code).toBe(0);
    expect(readFileSync(historyPath(), 'utf8')).not.toContain(CANARY);
  });

  it('says of a process whose lock it cannot see what its marker states: the host when it names one', async () => {
    await installFixtureKeyring();
    seedHistory();
    leavePresence('process-', ELSEWHERE, 'serve');
    leavePresence('process-', { pid: 4343, hostname: undefined, bootId: 'another-boot' }, 'print');

    const declined = await secure(['migrate'], 'no');

    expect(declined.code).toBe(1);
    expect(out()).toContain(
      'These processes could not be checked from here (their lock is kept on another machine or mount, or their owner record cannot be read)',
    );
    expect(out()).toContain(`pid 4242 on another-machine.example (serve; ${WHY_ELSEWHERE})`);
    expect(out()).toContain(`pid 4343 (print; ${WHY_ELSEWHERE})`);
  });

  it('says the same of a process of this kernel whose marker is reached through another filesystem', async () => {
    await installFixtureKeyring();
    seedHistory();
    leavePresence('process-', { pid: 4444, device: 'another-device' }, 'serve');

    await secure(['migrate'], 'no');

    expect(out()).toMatch(described(4444, `serve; ${WHY_ELSEWHERE}`));
  });

  it('says of a presence whose owner record it cannot read only that, naming no process', async () => {
    await installFixtureKeyring();
    seedHistory();
    const unreadable = leavePresence('process-', ELSEWHERE, 'serve');
    // As an earlier build recorded its owner: no device, so not a record this one judges.
    writeFileSync(
      join(unreadable, '.owner.json'),
      JSON.stringify({ pid: 4545, startTime: 'then' }),
    );

    await secure(['migrate'], 'no');

    expect(out()).toContain('a process (serve; no readable owner record)');
    expect(out()).not.toContain('4545');
  });

  it('refuses past another migration it cannot check, and never offers proceed for one', async () => {
    await installFixtureKeyring();
    seedHistory();
    const before = readFileSync(historyPath(), 'utf8');
    leavePresence('migration-', ELSEWHERE);

    const { code, questions } = await secure(['migrate'], 'proceed');

    expect(code).toBe(1);
    expect(questions).toEqual([]);
    expect(err()).toContain('pid 4242 on another-machine.example (secure migrate; ');
    expect(readFileSync(historyPath(), 'utf8')).toBe(before);
  });

  it('refuses while a compaction runs, as a compaction refuses while it runs', async () => {
    await installFixtureKeyring();
    seedHistory();
    const before = readFileSync(historyPath(), 'utf8');
    const other = liveProcess();
    leavePresence('migration-', other, 'secure compact');

    const { code, questions } = await secure(['migrate'], 'y');

    expect(code).toBe(1);
    expect(questions).toEqual([]);
    expect(err()).toMatch(described(other.pid, 'secure compact'));
    expect(readFileSync(historyPath(), 'utf8')).toBe(before);
  });

  it('is incomplete, exit 5, saying what to do first, when a record has another name or a transcript is a link', async () => {
    await installFixtureKeyring();
    seedHistory();
    const sessions = runtime.layout.userPaths.sessions;
    new NodeSessionStore(sessions, { sealing: 'plain' }).save({
      id: 'user_linked',
      cwd: '/work',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
      messages: [],
    });
    const otherName = join(home, 'a-backup-of-the-record.json');
    linkSync(join(sessions, 'user_linked.json'), otherName);
    const subagents = join(runtime.config.storage.logRoot, 'user_saved', 'subagents');
    mkdirSync(subagents, { recursive: true });
    const target = join(home, 'elsewhere.jsonl');
    writeFileSync(target, `{"note":"${CANARY}"}\n`);
    symlinkSync(target, join(subagents, 'task_1.jsonl'));

    const { code } = await secure(['migrate'], 'y');

    expect(code, out()).toBe(EXIT_INCOMPLETE);
    const summary = out().slice(out().indexOf('test-product secure migrate: incomplete'));
    for (const refused of [join(sessions, 'user_linked.json'), join(subagents, 'task_1.jsonl')]) {
      expect(summary).toContain(
        `Not followed or replaced (links, files with another name, or not regular files), so what they hold is still there: ${refused}.`,
      );
    }
    expect(
      summary.split('Move each aside, or remove its other name, yourself; then run this again.'),
    ).toHaveLength(3);
    expect(readFileSync(otherName, 'utf8')).toContain('user_linked');
    expect(readFileSync(target, 'utf8')).toContain(CANARY);
  });

  it('does not call a run complete while a record with an unsafe name remains plain', async () => {
    await installFixtureKeyring();
    const sessions = runtime.layout.userPaths.sessions;
    mkdirSync(sessions, { recursive: true });
    const unsafe = join(sessions, 'not an id.json');
    writeFileSync(unsafe, `{"note":"${CANARY}"}`);

    const { code } = await secure(['migrate'], 'y');

    expect(code, out()).toBe(EXIT_INCOMPLETE);
    expect(out()).toContain(`Left as they are, since their names are not session ids: ${unsafe}.`);
    expect(readFileSync(unsafe, 'utf8')).toContain(CANARY);
  });

  it('does not call a run complete while a recorded project cannot be migrated on this host', async () => {
    await installFixtureKeyring();
    const project = await trustedProject();

    const { code } = await secure(['migrate'], 'y', undefined, {
      migrationSteps: createMigrationSteps({
        platform: 'darwin',
        temporaryDirectory: join(home, 'shared-tmp'),
      }),
    });

    expect(code, out()).toBe(EXIT_INCOMPLETE);
    expect(out()).toContain(`Project ${project}: left as it is`);
    expect(
      readFileSync(
        join(project, runtime.layout.projectStateDirectories.sessions, 'project_one.json'),
        'utf8',
      ),
    ).toContain(CANARY);
  });

  it('does not call a run complete while a recent editor buffer remains plain', async () => {
    await installFixtureKeyring();
    const editor = join(home, 'shared-tmp', 'test-product-editor-AbC123');
    mkdirSync(editor, { recursive: true });
    writeFileSync(join(editor, 'buffer.md'), CANARY);

    const { code } = await secure(['migrate'], 'y');

    expect(code, out()).toBe(EXIT_INCOMPLETE);
    expect(out()).toContain('used within the last day left for a later run');
    expect(readFileSync(join(editor, 'buffer.md'), 'utf8')).toBe(CANARY);
  });

  // Only Linux can prove that a project write stays under the trusted root, so only there does a project hold records.
  it.skipIf(process.platform !== 'linux')(
    'is incomplete, exit 5, when a project record has another name or its pending memory candidates are a link',
    async () => {
      await installFixtureKeyring();
      seedHistory();
      const project = await trustedProject();
      const record = join(
        project,
        runtime.layout.projectStateDirectories.sessions,
        'project_one.json',
      );
      linkSync(record, join(home, 'a-backup-of-the-project-record.json'));
      const memory = join(project, runtime.layout.projectStateDirectories.memory);
      mkdirSync(memory, { recursive: true });
      const elsewhere = join(home, 'pending-elsewhere.json');
      writeFileSync(elsewhere, JSON.stringify({ version: 1, records: [{ text: CANARY }] }));
      symlinkSync(elsewhere, join(memory, 'pending.json'));

      const { code } = await secure(['migrate'], 'y');

      expect(code, out()).toBe(EXIT_INCOMPLETE);
      expect(out()).toContain(
        `so what they hold is still there: ${runtime.layout.projectStateDirectories.sessions}/project_one.json.`,
      );
      expect(out()).toContain(
        `Pending memory candidates (${runtime.layout.projectStateDirectories.memory}/pending.json): not a regular file, so not followed; move it aside yourself, then run this again.`,
      );
      expect(readFileSync(record, 'utf8')).toContain(CANARY);
      expect(readFileSync(elsewhere, 'utf8')).toContain(CANARY);
    },
  );

  it('continuing past an unchecked process with proceed deletes nothing that process may be using', async () => {
    await installFixtureKeyring();
    seedHistory();
    const sessions = runtime.layout.userPaths.sessions;
    mkdirSync(sessions, { recursive: true });
    const temp = join(sessions, `user_saved.json.${OTHER_PID}.tmp`);
    writeFileSync(temp, CANARY);
    age(temp, 10 * 60 * 1000);
    const handoff = join(runtime.layout.userRoot, 'handoff', 'device_1', 'h-1.json');
    mkdirSync(join(handoff, '..'), { recursive: true });
    writeFileSync(handoff, CANARY);
    const project = process.platform === 'linux' ? await trustedProject() : undefined;
    const pending =
      project === undefined
        ? undefined
        : join(project, runtime.layout.projectStateDirectories.memory, 'pending.json');
    if (pending !== undefined) {
      mkdirSync(join(pending, '..'), { recursive: true });
      writeFileSync(pending, JSON.stringify({ version: 1, records: [{ text: CANARY }] }));
    }
    leavePresence('process-', ELSEWHERE);

    const { code } = await secure(['migrate'], 'proceed');

    // Plaintext is still there, so the run is not complete: it says to run again once the process it
    // could not check is gone.
    expect(code, out()).toBe(EXIT_INCOMPLETE);
    expect(out()).toContain('secure migrate: incomplete');
    expect(out()).toContain('run it again once those processes are gone');
    expect(existsSync(temp)).toBe(true);
    expect(existsSync(handoff)).toBe(true);
    if (pending !== undefined) expect(existsSync(pending)).toBe(true);
    expect(readFileSync(historyPath(), 'utf8')).not.toContain(CANARY);
  });

  it.each([
    ["a crashed write's temp file", 'temp'],
    ['a kept-aside hand-off', 'handoff'],
  ] as const)(
    'ends incomplete when proceed past an unchecked process leaves only %s',
    async (_label, kind) => {
      await installFixtureKeyring();
      seedHistory();
      const left =
        kind === 'temp'
          ? join(runtime.layout.userPaths.sessions, `user_saved.json.${OTHER_PID}.tmp`)
          : join(runtime.layout.userRoot, 'handoff', 'device_1', 'h-1.json');
      mkdirSync(join(left, '..'), { recursive: true });
      writeFileSync(left, CANARY);
      age(left, 10 * 60 * 1000);
      leavePresence('process-', ELSEWHERE);

      const { code } = await secure(['migrate'], 'proceed');

      expect(code, out()).toBe(EXIT_INCOMPLETE);
      expect(existsSync(left)).toBe(true);
    },
  );

  // Only Linux can prove that a project write stays under the trusted root, so only there does a project hold records.
  it.runIf(process.platform === 'linux')(
    'ends incomplete when proceed past an unchecked process leaves only pending memory candidates',
    async () => {
      await installFixtureKeyring();
      seedHistory();
      const project = await trustedProject();
      const pending = join(project, runtime.layout.projectStateDirectories.memory, 'pending.json');
      mkdirSync(join(pending, '..'), { recursive: true });
      writeFileSync(pending, JSON.stringify({ version: 1, records: [{ text: CANARY }] }));
      leavePresence('process-', ELSEWHERE);

      const { code } = await secure(['migrate'], 'proceed');

      expect(code, out()).toBe(EXIT_INCOMPLETE);
      expect(out()).toContain('left as they are, since some processes could not be checked');
      expect(existsSync(pending)).toBe(true);
    },
  );

  it('still completes past an unchecked process when there is nothing for it to have left', async () => {
    await installFixtureKeyring();
    seedHistory();
    leavePresence('process-', ELSEWHERE);

    const { code } = await secure(['migrate'], 'proceed');

    expect(code, out()).toBe(0);
  });

  it('a plan that fails still ends with the status a repaired sealing key calls for', async () => {
    const keyring = await fixtureKeyring();
    const stranger = await createKeyring({ passphrase: OTHER_PASSPHRASE });
    stranger.unlocked.lock();
    writeKeyringFile(withSwappedSealingKey(keyring.keyring, stranger.keyring));
    const step: IMigrationStep = {
      title: 'the test store',
      plan: () => {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      },
      run: async () => ({ lines: [], complete: true }),
    };

    const { code, questions } = await secure(['migrate'], 'y', undefined, {
      migrationSteps: [step],
    });

    expect(code).toBe(4);
    expect(questions).toEqual([]);
    expect(err()).toMatch(/WARNING/u);
    expect(err()).toContain('The plan could not be made (Error). Nothing was changed.');
    expect(markers()).toEqual([]);
  });

  it('tells the person that processes which said they could not mark themselves are invisible to it', async () => {
    await installFixtureKeyring();
    seedHistory();

    await secure(['migrate'], 'no');

    expect(normalized(out())).toContain(
      'including ones started by an older build and ones that said they could not mark themselves: those are not visible here',
    );
  });

  it('is incomplete, exit 5, when it must leave the history as it is', async () => {
    await installFixtureKeyring();
    mkdirSync(runtime.layout.userRoot, { recursive: true });
    const target = join(home, 'dotfiles-history.jsonl');
    writeFileSync(target, `${JSON.stringify(entry(1))}\n`);
    symlinkSync(target, historyPath());

    const { code } = await secure(['migrate'], 'y');

    expect(code).toBe(EXIT_INCOMPLETE);
    expect(out()).toContain('test-product secure migrate: incomplete');
    expect(out()).toMatch(/Prompt history \(.*\): left as it is, since it is not a regular file/u);
    expect(readFileSync(target, 'utf8')).toContain(CANARY);
  });

  it('says on macOS that its durability rests on a flush that does not empty the drive cache', async () => {
    await installFixtureKeyring();
    seedHistory();

    await secure(['migrate'], 'no', undefined, { platform: 'darwin' });
    const onDarwin = out();
    log = [];
    await secure(['migrate'], 'no', undefined, { platform: 'linux' });

    expect(onDarwin).toContain(MACOS_DURABILITY_CAVEAT);
    expect(out()).not.toContain(MACOS_DURABILITY_CAVEAT);
  });

  it('judges a crashed write’s temp file against when it started, in a directory nothing changed in since', async () => {
    await installFixtureKeyring();
    seedHistory();
    const sessions = runtime.layout.userPaths.sessions;
    mkdirSync(sessions, { recursive: true });
    const temp = join(sessions, `deleted_one.json.${OTHER_PID}.tmp`);
    writeFileSync(temp, CANARY);
    age(temp, 10 * 60 * 1000);
    age(sessions, 10 * 60 * 1000);

    const { code } = await secure(['migrate'], 'y');

    expect(code, out()).toBe(0);
    expect(existsSync(temp)).toBe(false);
  });

  it('sweeps the presence of processes that are gone', async () => {
    await installFixtureKeyring();
    seedHistory();
    const gone = leavePresence('process-', ENDED, 'print');

    const { code } = await secure(['migrate'], 'y');

    expect(code).toBe(0);
    expect(existsSync(gone)).toBe(false);
  });

  it('exits 5, saying to run it again, when a step leaves something plain', async () => {
    await installFixtureKeyring();
    const step: IMigrationStep = {
      title: 'the test store',
      plan: () => ({ lines: ['Test store: 1 plain file.'] }),
      run: async () => ({ lines: ['Test store: 1 file is still plain.'], complete: false }),
    };

    const { code } = await secure(['migrate'], 'y', undefined, { migrationSteps: [step] });

    expect(code).toBe(EXIT_INCOMPLETE);
    expect(out()).toContain('  Test store: 1 plain file.');
    expect(out()).toContain('test-product secure migrate: incomplete');
    expect(out()).toContain('run `test-product secure migrate` again to finish');
  });

  it('stops with exit 5, naming it, when a product process appears before a commit point', async () => {
    await installFixtureKeyring();
    const appeared = liveProcess();
    let changed = false;
    const step: IMigrationStep = {
      title: 'the test store',
      plan: () => ({ lines: ['Test store: 1 plain file.'] }),
      run: async (context) => {
        leavePresence('process-', appeared, 'serve');
        context.recheckPresence();
        changed = true;
        return { lines: [], complete: true };
      },
    };

    const { code } = await secure(['migrate'], 'y', undefined, { migrationSteps: [step] });

    expect(code).toBe(EXIT_INCOMPLETE);
    expect(changed).toBe(false);
    expect(out()).toContain('Stopped before changing the test store: 1 process started meanwhile:');
    expect(out()).toMatch(described(appeared.pid, 'serve'));
  });
});

describeSealing('secure compact', () => {
  it('unlocks and compacts the history under one key, under its marker, asking nothing', async () => {
    await installFixtureKeyring();
    const texts = seedHistory();
    const actual = (
      await vi.importActual<typeof import('../../product/session-stores.js')>(
        '../../product/session-stores.js',
      )
    ).compactProductPromptHistory;
    let markedWhileCompacting: string[] = [];
    compactions.mockImplementationOnce((productRuntime, holder, options) => {
      markedWhileCompacting = markers();
      return actual(productRuntime, holder, options);
    });

    const { code, questions } = await secure(['compact']);

    expect(code).toBe(0);
    expect(questions).toEqual([]);
    expect(out()).toBe(
      `Prompt history (${historyPath()}): 5 entries sealed, one per line, under one key (2 were plain).\n`,
    );
    expect(markedWhileCompacting).toHaveLength(1);
    expect(markers()).toEqual([]);
    expect(await readBack()).toEqual({ texts, keyOpenings: 1 });
  });

  it('refuses while another migration or compaction runs, and changes nothing', async () => {
    await installFixtureKeyring();
    seedHistory();
    const before = readFileSync(historyPath(), 'utf8');
    const other = liveProcess();
    leavePresence('migration-', other);

    const { code } = await secure(['compact']);

    expect(code).toBe(1);
    expect(err()).toMatch(described(other.pid, 'secure migrate'));
    expect(readFileSync(historyPath(), 'utf8')).toBe(before);
    expect(compactions).not.toHaveBeenCalled();
  });

  it('exits 5, saying how much was lost, when the catch-up fails after the swap', async () => {
    await installFixtureKeyring();
    seedHistory();
    compactions.mockResolvedValueOnce({
      status: 'compacted',
      entries: 5,
      fromPlain: 2,
      caughtUp: 0,
      carriedOver: 0,
      droppedTail: false,
      plainLinesAfter: 0,
      catchUpFailed: { unreadBytes: 42, reason: 'ArtifactLockedError' },
    });

    const { code } = await secure(['compact']);

    expect(code).toBe(EXIT_INCOMPLETE);
    expect(normalized(out())).toContain(
      'The catch-up stopped (ArtifactLockedError) with 42 bytes appended to the replaced history unread; those prompts are still in their session records.',
    );
  });

  it('exits 5 when a plain line reaches the new history while it catches up', async () => {
    await installFixtureKeyring();
    seedHistory();
    const actual = (
      await vi.importActual<typeof import('../../product/session-stores.js')>(
        '../../product/session-stores.js',
      )
    ).compactProductPromptHistory;
    let appended = false;
    compactions.mockImplementationOnce((productRuntime, holder) =>
      actual(productRuntime, holder, {
        pause: async () => {
          if (appended) return;
          appended = true;
          appendFileSync(historyPath(), `${JSON.stringify(entry(9))}\n`);
        },
      }),
    );

    const { code } = await secure(['compact']);

    expect(code).toBe(EXIT_INCOMPLETE);
    expect(out()).toMatch(/1 plain line reached it meanwhile/u);
  });

  it('exits 5 when history keeps a line whose contents cannot be verified', async () => {
    await installFixtureKeyring();
    compactions.mockResolvedValueOnce({
      status: 'compacted',
      entries: 1,
      fromPlain: 0,
      caughtUp: 0,
      carriedOver: 1,
      droppedTail: false,
      plainLinesAfter: 0,
    });

    const { code } = await secure(['compact']);

    expect(code).toBe(EXIT_INCOMPLETE);
    expect(out()).toContain('1 line that do not open here kept as they are.');
  });

  it('says the history was removed, and puts nothing back, when it is deleted while being compacted', async () => {
    await installFixtureKeyring();
    seedHistory();
    const actual = (
      await vi.importActual<typeof import('../../product/session-stores.js')>(
        '../../product/session-stores.js',
      )
    ).compactProductPromptHistory;
    compactions.mockImplementationOnce((productRuntime, holder) =>
      actual(productRuntime, holder, { beforeCommit: () => rmSync(historyPath()) }),
    );

    const { code } = await secure(['compact']);

    expect(code).toBe(0);
    expect(out()).toBe(
      `Prompt history (${historyPath()}): removed while this compaction ran, so nothing was put in its place.\n`,
    );
    expect(existsSync(historyPath())).toBe(false);
  });

  it('refuses a history that is a symbolic link, and leaves it as it is', async () => {
    await installFixtureKeyring();
    mkdirSync(runtime.layout.userRoot, { recursive: true });
    const target = join(home, 'dotfiles-history.jsonl');
    writeFileSync(target, `${JSON.stringify(entry(1))}\n`);
    symlinkSync(target, historyPath());

    const { code } = await secure(['compact']);

    expect(code).toBe(EXIT_INCOMPLETE);
    expect(err()).toMatch(/left as it is, since it is not a regular file/u);
    expect(readFileSync(target, 'utf8')).toContain(CANARY);
  });
});
