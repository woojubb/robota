/**
 * The sessions `secure migrate` sealed from plaintext: sealing says nothing about who wrote a
 * file any program of the user could have written, so they stay unverified unless the person, asked
 * once at the end of a finished run, marks them as theirs. Driven as a person at a terminal would, as
 * `secure-migrate.test.ts` drives the rest of the command.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { holdProcessMarker } from '@robota-sdk/agent-os/node-lock/testing';
import { createNodeWorkspaceTrustService } from '@robota-sdk/agent-framework/node';
import { createKeyring, serializeKeyring } from '@robota-sdk/agent-keyring';
import { NodeSessionStore } from '@robota-sdk/agent-session/node';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { HeldTerminal, WITHOUT_AN_ANSWER } from '../../__tests__/helpers/held-terminal.js';
import { resolveRuntimeAgain } from '../../__tests__/helpers/secure-product-state.js';
import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { approveTestWorkspace } from '../../__tests__/helpers/approve-test-workspace.js';
import { startTestRuntimeBroker } from '../../__tests__/helpers/test-workspace-root-broker.js';
import {
  assertProductConversationLaunch,
  overrideProductSecureMode,
} from '../../product/session-sealing.js';
import { KeyHolderArtifactSealer } from '@robota-sdk/agent-local-host';
import { KeyHolder } from '@robota-sdk/agent-local-host';
import { createKeyringFileStore, writeProductConversationMode } from '@robota-sdk/agent-local-host';
import { runSecureCommand, type ISecureCommandOptions } from '../secure-command.js';
import {
  acceptMigratedQuestion,
  migratedUnverifiedMessage,
  type IMigrationStep,
} from '../secure-migrate.js';
import {
  FIXTURE_PASSPHRASE,
  OTHER_PASSPHRASE,
  fixtureKeyring,
  scriptedSecureTerminal,
  withSwappedSealingKey,
} from './helpers.js';
import { patientMigrationSteps } from './patient-migration-steps.js';

import type { IHeldTerminalOptions } from '../../__tests__/helpers/held-terminal.js';
import type { ICliRuntimeContext } from '../../product/runtime-context.js';

const CANARY = 'CANARY-5c2a-migrated-session';

let home: string;
let runtime: ICliRuntimeContext;
let log: Array<readonly ['out' | 'err', string]>;
let broker: Awaited<ReturnType<typeof startTestRuntimeBroker>> | undefined;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'secure-migrate-sessions-')));
  mkdirSync(join(home, 'shared-tmp'));
  runtime = createTestProductRuntime('test-product', { HOME: home });
  overrideProductSecureMode(runtime, true);
  log = [];
});

afterEach(async () => {
  await broker?.close();
  broker = undefined;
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

function fileStore(): ReturnType<typeof createKeyringFileStore> {
  return createKeyringFileStore({
    path: runtime.layout.userPaths.keyring,
    root: runtime.layout.userRoot,
  });
}

async function installFixtureKeyring(): Promise<void> {
  const { keyring } = await fixtureKeyring();
  mkdirSync(runtime.layout.userPaths.secure, { recursive: true });
  writeFileSync(runtime.layout.userPaths.keyring, serializeKeyring(keyring), { mode: 0o600 });
}

/** Runs `secure <args>` as a person at a terminal would, answering the plan with `answer`. */
async function secure(
  args: readonly string[],
  answer: string | undefined,
  overrides: Partial<ISecureCommandOptions> = {},
): Promise<{ code: number }> {
  const terminal = scriptedSecureTerminal({ passphrase: FIXTURE_PASSPHRASE });
  // It asks the workspace broker of its state: this one, in place of a start of its own that has a limit.
  broker ??= await startTestRuntimeBroker(runtime);
  const code = await runSecureCommand(args, {
    productRuntime: runtime,
    stdout: (text) => log.push(['out', text]),
    stderr: (text) => log.push(['err', text]),
    stdinIsTTY: true,
    stdoutIsTTY: true,
    openTerminal: () => terminal.session,
    confirm: async (question) => {
      if (answer === undefined) throw new Error(`nothing to answer to: ${question}`);
      return answer;
    },
    migrationSteps: patientMigrationSteps({ temporaryDirectory: join(home, 'shared-tmp') }),
    ...overrides,
  });
  return { code };
}

/** A git worktree under home holding plain project state, trusted. */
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
  broker ??= await startTestRuntimeBroker(runtime);
  if ((await approveTestWorkspace(root, runtime)) !== 0)
    throw new Error('live project approval failed');
  return root;
}

// Secure conversations are unavailable on Windows, so `secure enable` and `secure migrate` refuse there.
const describeMigration = describe.skipIf(process.platform === 'win32');

describeMigration('the sessions a migration sealed from plaintext', () => {
  /** Two plain records, as a store that keeps them plain writes them. */
  function seedPlainSessions(): void {
    const store = new NodeSessionStore(runtime.layout.userPaths.sessions, { sealing: 'plain' });
    for (const id of ['plain_one', 'plain_two']) {
      store.save({
        id,
        cwd: join(home, 'work'),
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
        messages: [],
      });
    }
  }

  /** Whose a newly unlocked process says each record is. */
  async function authorshipOf(
    ids: readonly string[],
    directory = runtime.layout.userPaths.sessions,
  ): Promise<unknown[]> {
    const holder = new KeyHolder({ store: fileStore(), policy: { idleMs: 0 } });
    await holder.unlock({ type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
    const sealer = new KeyHolderArtifactSealer(holder);
    const store = new NodeSessionStore(directory, {
      sealing: { sealer },
    });
    const seen = ids.map((id) => {
      const outcome = store.load(id);
      return outcome.status === 'valid' ? outcome.authorship : outcome.status;
    });
    sealer.dispose();
    holder.lock('explicit');
    return seen;
  }

  /** `secure migrate` with one answer per question, in order. */
  async function migrate(answers: readonly string[], interactive: boolean) {
    const questions: string[] = [];
    const queue = [...answers];
    const { code } = await secure(['migrate'], undefined, {
      interactive,
      confirm: async (question) => {
        questions.push(question);
        const answer = queue.shift();
        if (answer === undefined) throw new Error(`nothing to answer to: ${question}`);
        return answer;
      },
    });
    return { code, questions };
  }

  it('imports verified sealed user records before enabling the dedicated store', async () => {
    await installFixtureKeyring();
    seedPlainSessions();

    const { code } = await secure(['enable'], 'y', { interactive: false });

    expect(code, `${out()}\n${err()}`).toBe(0);
    expect(
      resolveRuntimeAgain(runtime).conversationMode,
    ).toBe('secure');
    for (const id of ['plain_one', 'plain_two']) {
      const source = readFileSync(join(runtime.layout.userPaths.sessions, `${id}.json`));
      const archive = readFileSync(
        join(runtime.layout.userRoot, 'secure-v1', 'sessions', `${id}.json`),
      );
      expect(archive).toEqual(source);
      expect(archive.toString('utf8')).not.toContain(id);
    }
  });

  it('keeps both copies and preparation state on an archive collision, then resumes', async () => {
    await installFixtureKeyring();
    seedPlainSessions();
    writeProductConversationMode(runtime.layout.userRoot, 'plain', 'plain');
    const target = join(runtime.layout.userRoot, 'secure-v1', 'sessions', 'plain_one.json');
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, 'different existing bytes', { mode: 0o600 });

    const first = await secure(['enable'], 'y', { interactive: false });

    expect(first.code).toBe(5);
    expect(
      resolveRuntimeAgain(runtime).conversationMode,
    ).toBe('preparing');
    expect(readFileSync(target, 'utf8')).toBe('different existing bytes');
    expect(
      readFileSync(join(runtime.layout.userPaths.sessions, 'plain_one.json'), 'utf8'),
    ).not.toContain('plain_one');

    rmSync(target);
    const preparing = resolveRuntimeAgain(runtime);
    const resumed = await secure(['enable'], 'y', {
      interactive: false,
      productRuntime: preparing,
    });
    expect(resumed.code, `${out()}\n${err()}`).toBe(0);
    expect(readFileSync(target)).toEqual(
      readFileSync(join(runtime.layout.userPaths.sessions, 'plain_one.json')),
    );
  });

  it('are offered once, at the end of a finished run, and a yes marks exactly them as yours', async () => {
    await installFixtureKeyring();
    seedPlainSessions();

    const { code, questions } = await migrate(['y', 'y'], true);

    expect(code).toBe(0);
    expect(questions).toEqual(['Migrate now? [y/N] ', acceptMigratedQuestion(2)]);
    expect(out()).toContain('Marked 2 migrated sessions as yours.');
    expect(await authorshipOf(['plain_one', 'plain_two'])).toEqual(['verified', 'verified']);
  });

  it('leave a session open in another process plain, naming it, and seal the rest', async () => {
    await installFixtureKeyring();
    seedPlainSessions();
    // Another process that runs holds plain_two's writer marker.
    const open = holdProcessMarker(join(runtime.layout.userPaths.sessions, 'claims'), 'plain_two');
    onTestFinished(() => open.abandon());
    const before = readFileSync(join(runtime.layout.userPaths.sessions, 'plain_two.json'));

    await migrate(['y', 'y'], true);

    expect(out()).toMatch(/open in another process[^\n]*: plain_two\./);
    expect(readFileSync(join(runtime.layout.userPaths.sessions, 'plain_two.json'))).toEqual(before);
    expect((await authorshipOf(['plain_one']))[0]).not.toBe('locked');
  });

  it('stay unverified at anything but yes, and the run says each asks on its first resume', async () => {
    await installFixtureKeyring();
    seedPlainSessions();

    const { code, questions } = await migrate(['y', 'n'], true);

    expect(code).toBe(0);
    expect(questions).toEqual(['Migrate now? [y/N] ', acceptMigratedQuestion(2)]);
    expect(out()).toContain(migratedUnverifiedMessage(2));
    expect(await authorshipOf(['plain_one', 'plain_two'])).toEqual(['unverified', 'unverified']);
  });

  it('are not asked about with no one to answer: the run says they are unverified', async () => {
    await installFixtureKeyring();
    seedPlainSessions();

    const { code, questions } = await migrate(['y'], false);

    expect(code).toBe(0);
    expect(questions).toEqual(['Migrate now? [y/N] ']);
    expect(out()).toContain(
      'The 2 migrated sessions are unverified: they came from plaintext files that any program of ' +
        'your user could have written. Each asks whether it is yours the first time it is resumed.',
    );
    expect(await authorshipOf(['plain_one', 'plain_two'])).toEqual(['unverified', 'unverified']);
  });

  /** `secure <action>` whose questions stand on this process's own terminal, on which `replies` come in order. */
  async function atTheTerminal(
    action: 'enable' | 'migrate',
    replies: ReadonlyArray<readonly [question: string, reply: (terminal: HeldTerminal) => void]>,
    { tty = true, ...overrides }: IHeldTerminalOptions & Partial<ISecureCommandOptions> = {},
  ): Promise<{ readonly code: number; readonly asked: string }> {
    vi.stubEnv('TERM', 'xterm');
    onTestFinished(() => void vi.unstubAllEnvs());
    log = [];
    const terminal = new HeldTerminal({ tty });
    const run = secure([action], undefined, {
      confirm: undefined,
      stdinIsTTY: undefined,
      stdoutIsTTY: undefined,
      ...overrides,
    });
    for (const [question, reply] of replies) {
      await terminal.shows(question, run);
      reply(terminal);
    }
    const { code } = await run;
    expect(terminal.shown('stdout')).toBe('');
    return { code, asked: terminal.shown('stderr') };
  }

  const FIRST = 'Migrate now? [y/N] ';
  const yes = (terminal: HeldTerminal): void => terminal.types('y\r\n');
  const [, leave] = WITHOUT_AN_ANSWER[0]!;
  const plainRecord = (): string =>
    readFileSync(join(runtime.layout.userPaths.sessions, 'plain_one.json'), 'utf8');

  it.each(['migrate', 'enable'] as const)(
    'stay plain when nobody answers whether to start `secure %s`, which ends with 1',
    async (action) => {
      await installFixtureKeyring();
      seedPlainSessions();
      const before = plainRecord();

      const { code } = await atTheTerminal(action, [[FIRST, leave]]);

      expect(code).toBe(1);
      expect(err()).toBe('The question was not answered. Nothing was changed.\n');
      expect(plainRecord()).toBe(before);
      expect(resolveRuntimeAgain(runtime).conversationMode).toBe('plain');
    },
  );

  it('stay plain when nobody answers after the unlock repaired the keyring file, which is said', async () => {
    const { keyring } = await fixtureKeyring();
    mkdirSync(runtime.layout.userPaths.secure, { recursive: true });
    const stranger = await createKeyring({ passphrase: OTHER_PASSPHRASE });
    stranger.unlocked.lock();
    const swapped = serializeKeyring(withSwappedSealingKey(keyring, stranger.keyring));
    writeFileSync(runtime.layout.userPaths.keyring, swapped, { mode: 0o600 });
    seedPlainSessions();
    const before = plainRecord();

    const { code } = await atTheTerminal('migrate', [[FIRST, leave]]);

    // What every ending but a finished one exits with after a repair, a no among them.
    expect(code).toBe(4);
    expect(err().split('\n').slice(-2)).toEqual([
      'The question was not answered. Nothing else was changed; unlocking repaired the keyring ' +
        'file, as the warning says.',
      '',
    ]);
    expect(plainRecord()).toBe(before);
    expect(readFileSync(runtime.layout.userPaths.keyring, 'utf8')).toBe(serializeKeyring(keyring));
  });

  it.each(WITHOUT_AN_ANSWER)(
    'are sealed and not marked when nobody answers at the end of `secure migrate`, which ends with 1: %s',
    async (_how, left, options) => {
      await installFixtureKeyring();
      seedPlainSessions();

      const { code } = await atTheTerminal(
        'migrate',
        [
          [FIRST, yes],
          [acceptMigratedQuestion(2), left],
        ],
        { ...options, stdinIsTTY: true, interactive: true },
      );

      expect(code).toBe(1);
      expect(out()).toContain('test-product secure migrate: done\n');
      expect(err()).toBe(
        'The question was not answered. The migration is done, but the 2 migrated sessions are not ' +
          'marked as yours; each asks whether it is yours the first time it is resumed.\n',
      );
      expect(await authorshipOf(['plain_one', 'plain_two'])).toEqual(['unverified', 'unverified']);
    },
  );

  it('leave `secure enable` unfinished when nobody answers at its end, and it goes on from there', async () => {
    await installFixtureKeyring();
    seedPlainSessions();
    const archive = join(runtime.layout.userRoot, 'secure-v1', 'sessions');

    const first = await atTheTerminal('enable', [
      [FIRST, yes],
      [acceptMigratedQuestion(2), leave],
    ]);

    expect(first.code).toBe(1);
    expect(out()).toContain('test-product secure enable: stopped\n');
    expect(out()).not.toContain('Secure conversations are on');
    expect(err()).toBe(
      'The question was not answered. The migration is done, but the 2 migrated sessions are not ' +
        'marked as yours; each asks whether it is yours the first time it is resumed. Secure ' +
        'conversations are not on, and no session starts until they are: run `test-product secure ' +
        'enable` again to go on from there.\n',
    );
    expect(existsSync(archive)).toBe(false);
    const between = resolveRuntimeAgain(runtime);
    expect(between.conversationMode).toBe('preparing');
    expect(() => assertProductConversationLaunch(between, ['node', 'test-product'])).toThrow(
      'Secure conversation preparation is incomplete; run `test-product secure enable` to finish it',
    );
    expect(() =>
      assertProductConversationLaunch(between, ['node', 'test-product', 'secure', 'enable']),
    ).not.toThrow();

    const second = await atTheTerminal('enable', [[FIRST, yes]], { productRuntime: between });

    expect(second.code, `${out()}\n${err()}`).toBe(0);
    // Nothing is left to seal, so nothing is there to be marked at the end.
    expect(second.asked).not.toContain('Mark ');
    expect(out()).toContain('Secure conversations are on.');
    expect(resolveRuntimeAgain(runtime).conversationMode).toBe('secure');
    expect(await authorshipOf(['plain_one', 'plain_two'], archive)).toEqual([
      'unverified',
      'unverified',
    ]);
  });

  it('stay unverified at a no at the end of `secure enable`, which turns secure conversations on', async () => {
    await installFixtureKeyring();
    seedPlainSessions();

    const { code } = await atTheTerminal('enable', [
      [FIRST, yes],
      [acceptMigratedQuestion(2), (terminal) => terminal.types('n\r\n')],
    ]);

    expect(code, `${out()}\n${err()}`).toBe(0);
    expect(err()).toBe('');
    expect(out()).toContain(migratedUnverifiedMessage(2));
    expect(out()).toContain('Secure conversations are on.');
    expect(resolveRuntimeAgain(runtime).conversationMode).toBe('secure');
    const archive = join(runtime.layout.userRoot, 'secure-v1', 'sessions');
    expect(await authorshipOf(['plain_one', 'plain_two'], archive)).toEqual([
      'unverified',
      'unverified',
    ]);
  });

  it.each([
    ['migrate', /$/u],
    ['enable', / Secure conversations are not on, and no session starts until they are: run `test-product secure enable` again/u],
  ] as const)(
    'are said to be sealed when the answer at the end of `secure %s` cannot be read',
    async (action, holds) => {
      await installFixtureKeyring();
      seedPlainSessions();

      const { code } = await atTheTerminal(action, [
        [FIRST, yes],
        [
          acceptMigratedQuestion(2),
          (terminal) => terminal.input.destroy(new TypeError('The terminal is gone.')),
        ],
      ]);

      expect(code).toBe(1);
      expect(err()).toMatch(
        /^The answer could not be read \(TypeError\)\. The migration is done, but the 2 migrated sessions are not marked as yours;/u,
      );
      expect(err()).toMatch(holds);
      expect(resolveRuntimeAgain(runtime).conversationMode).not.toBe('secure');
    },
  );

  it.each([
    ['migrate', 'plain', 'test-product secure migrate: done\n'],
    ['enable', 'secure', 'Secure conversations are on.'],
  ] as const)(
    'are not asked about at the end of `secure %s` with stderr in a pipe: it finishes and says they are unverified',
    async (action, mode, finished) => {
      await installFixtureKeyring();
      seedPlainSessions();

      const { code, asked } = await atTheTerminal(action, [[FIRST, yes]], {
        tty: ['stdin', 'stdout'],
      });

      expect(code, `${out()}\n${err()}`).toBe(0);
      expect(asked).toBe(FIRST);
      expect(out()).toContain(finished);
      expect(out()).toContain(migratedUnverifiedMessage(2));
      expect(err()).toBe('');
      expect(resolveRuntimeAgain(runtime).conversationMode).toBe(mode);
    },
  );

  it.each(['migrate', 'enable'] as const)(
    'stay plain with stdin in a pipe: `secure %s` asks nothing and ends with 1',
    async (action) => {
      await installFixtureKeyring();
      seedPlainSessions();
      const before = plainRecord();

      const { code, asked } = await atTheTerminal(action, [], { tty: ['stdout', 'stderr'] });

      expect(code).toBe(1);
      expect(asked).toBe('');
      expect(out()).toBe('');
      expect(err()).toContain(`secure ${action} needs an interactive terminal`);
      expect(plainRecord()).toBe(before);
      expect(resolveRuntimeAgain(runtime).conversationMode).toBe('plain');
    },
  );

  // Only Linux can prove that a project write stays under the trusted root, so only there does a project hold records.
  it.skipIf(process.platform !== 'linux')(
    'include a trusted project’s records, which a yes marks as yours too',
    async () => {
      await installFixtureKeyring();
      const root = await trustedProject();
      const projectSessions = join(root, runtime.layout.projectStateDirectories.sessions);
      new NodeSessionStore(projectSessions, { sealing: 'plain' }).save({
        id: 'project_plain',
        cwd: root,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
        messages: [],
      });

      const { questions } = await migrate(['y', 'y'], true);

      expect(questions).toEqual(['Migrate now? [y/N] ', acceptMigratedQuestion(1)]);
      const holder = new KeyHolder({ store: fileStore(), policy: { idleMs: 0 } });
      await holder.unlock({ type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
      const sealer = new KeyHolderArtifactSealer(holder);
      const plain = Buffer.from(
        sealer.openBytes(readFileSync(join(projectSessions, 'project_plain.json')), {
          kind: 'session-record',
          id: 'project_plain',
        }),
      ).toString('utf8');
      sealer.dispose();
      holder.lock('explicit');
      // Tagged in place: the header only the unlocked keys make, in front of the same envelope.
      expect(plain).toMatch(/^robota-authorship\/v1 [A-Za-z0-9_-]{43}\n\{/u);
      expect(plain).toContain('"id": "project_plain"');
    },
  );

  it('are not asked about when the run sealed none', async () => {
    await installFixtureKeyring();

    const { questions } = await migrate(['y'], true);

    expect(questions).toEqual(['Migrate now? [y/N] ']);
    expect(out()).not.toContain('migrated session');
  });

  it('are said not to be marked when the keys locked before the marking, and stay unverified', async () => {
    await installFixtureKeyring();
    seedPlainSessions();
    let holder: KeyHolder | undefined;
    // A last step that only keeps the run's holder, so the keys can lock between the seal and the mark.
    const keepsHolder: IMigrationStep = {
      title: 'the holder',
      plan: () => ({ lines: [] }),
      run: async (context) => {
        holder = context.holder;
        return { lines: [], complete: true };
      },
    };
    const questions: string[] = [];

    const { code } = await secure(['migrate'], undefined, {
      interactive: true,
      migrationSteps: [
        ...patientMigrationSteps({ temporaryDirectory: join(home, 'shared-tmp') }),
        keepsHolder,
      ],
      confirm: async (question) => {
        questions.push(question);
        if (question === acceptMigratedQuestion(2)) holder?.lock('explicit');
        return 'y';
      },
    });

    expect(code, `${out()}\n${err()}`).toBe(0);
    expect(questions).toEqual(['Migrate now? [y/N] ', acceptMigratedQuestion(2)]);
    expect(out()).toContain(
      '2 more were not marked: the keys locked during the run; resume each to mark it.',
    );
    expect(out()).not.toContain('at the next unlock');
    expect(await authorshipOf(['plain_one', 'plain_two'])).toEqual(['unverified', 'unverified']);
  });
});

describeMigration('marking the migrated sessions when a batch cannot be marked', () => {
  it('marks the other batches, names the one it could not, and counts the locked apart from the changed', async () => {
    await installFixtureKeyring();
    const sealedBy = (
      title: string,
      migratedSessions: NonNullable<Awaited<ReturnType<IMigrationStep['run']>>['migratedSessions']>,
    ): IMigrationStep => ({
      title,
      plan: () => ({ lines: [`${title}: 1 plain file.`] }),
      run: async () => ({ lines: [], complete: true, migratedSessions }),
    });
    const failing = sealedBy('the failing store', {
      count: 2,
      adopt: () => {
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      },
    });
    const working = sealedBy('the working store', {
      count: 3,
      adopt: () =>
        ({ adopted: 1, locked: 1, changed: 1, unmarked: [] }) as unknown as ReturnType<
          NonNullable<Awaited<ReturnType<IMigrationStep['run']>>['migratedSessions']>['adopt']
        >,
    });

    const { code } = await secure(['migrate'], 'y', {
      migrationSteps: [failing, working],
      interactive: true,
    });

    expect(code, `${out()}\n${err()}`).toBe(0);
    expect(out(), err()).toContain('Marked 1 migrated session as yours.');
    expect(out()).toContain(
      '1 more was not marked: the keys locked during the run; resume it to mark it.',
    );
    expect(out()).toContain('1 other changed after this run sealed it and stays unverified.');
    expect(out()).toContain(
      'The 2 migrated sessions of the failing store could not be marked (Error); they stay unverified.',
    );
  });
});
