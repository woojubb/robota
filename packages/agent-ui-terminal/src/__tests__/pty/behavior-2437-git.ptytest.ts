/**
 * `/git status`, `/git diff` and `/git commit` on the BUILT CLI binary, in
 * a real PTY, over a throwaway git repository. The four User Execution scenarios of the spec, as a
 * machine runs them: read path, commit path, nothing staged, headless cancel.
 *
 * Runs under `test:pty` against the built CLI (`pnpm --filter @robota-sdk/agent-cli build` first).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  exitTui,
  grantWorkspaceTrust,
  PROMPT,
  removeCliFixture,
  spawnTui,
  thenIdle,
} from './pty-driver.js';
import { ptyHangBoundMs } from './spawn-pty.js';
import { createPtyEnv } from './isolated-home.js';

import type { IPtySession } from './pty-driver.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const AGENT_BIN = join(REPO_ROOT, 'packages/agent-cli/bin/agent.cjs');

const DOWN = '\x1b[B';
const UP = '\x1b[A';

interface IFixture {
  root: string;
  repo: string;
  home: string;
  env: NodeJS.ProcessEnv;
}

/** A hermetic git environment: isolated HOME, no system config, signing off. */
function gitEnv(home: string): NodeJS.ProcessEnv {
  const globalConfig = join(home, 'gitconfig');
  writeFileSync(globalConfig, '[commit]\n\tgpgsign = false\n');
  return {
    ...createPtyEnv({ HOME: home }),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: globalConfig,
  };
}

function git(fixture: IFixture, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: fixture.repo,
    env: fixture.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** The dummy provider profile under the isolated HOME — boot/slash/exit make zero model calls. */
function writeProviderSettings(home: string): void {
  const dir = join(home, 'state');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({
      currentProvider: 'anthropic',
      providers: {
        anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'pty-dummy-key' },
      },
    }),
    'utf8',
  );
}

/**
 * One commit holding `greeting.txt` and `notes.txt`; then `greeting.txt` edited and STAGED (when
 * `stage`), `notes.txt` edited and left unstaged, `scratch.log` created untracked.
 */
function makeFixture(stage: boolean): IFixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-git-pty-')));
  const home = join(root, 'home');
  const repo = join(root, 'repo');
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  writeProviderSettings(home);
  const fixture: IFixture = { root, repo, home, env: gitEnv(home) };
  git(fixture, 'init', '-q', '-b', 'main');
  git(fixture, 'config', 'user.name', 'Scenario Fixture');
  git(fixture, 'config', 'user.email', 'scenario@example.com');
  git(fixture, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'greeting.txt'), 'hello\n');
  writeFileSync(join(repo, 'notes.txt'), 'note one\n');
  git(fixture, 'add', '--', 'greeting.txt', 'notes.txt');
  git(fixture, 'commit', '-q', '-m', 'chore: base');
  if (stage) {
    writeFileSync(join(repo, 'greeting.txt'), 'hello\nhello world\n');
    git(fixture, 'add', '--', 'greeting.txt');
  }
  writeFileSync(join(repo, 'notes.txt'), 'note one\nnote two\n');
  writeFileSync(join(repo, 'scratch.log'), 'scratch\n');
  return fixture;
}

function commitCount(fixture: IFixture): number {
  return git(fixture, 'log', '--oneline').trim().split('\n').length;
}

function porcelain(fixture: IFixture): string[] {
  return git(fixture, 'status', '--porcelain')
    .split('\n')
    .filter((line) => line.length > 0);
}

/** Run a slash command until it has given `answer` and is over; returns what was drawn. */
async function run(session: IPtySession, command: string, answer: RegExp): Promise<string> {
  const since = await session.submit(command);
  await session.waitForSince(since, thenIdle(answer));
  return session.snapshotSince(since);
}

/** Run `/git commit <message>` until its question is on the terminal; returns the dialog as drawn. */
async function askToCommit(session: IPtySession, message: string): Promise<string> {
  const since = await session.submit(`/git commit ${message}`);
  await session.waitForSince(
    since,
    /Commit 1 staged file\(s\)\?[\s\S]*> (?:Yes|No)[\s\S]*Enter Select/,
  );
  return session.snapshotSince(since);
}

/** The confirmation's current highlight, from the newest `> Yes` / `> No` in the transcript. */
function currentHighlight(session: IPtySession): string | undefined {
  const matches = session.snapshot().match(/> (Yes|No)\b/g);
  return matches?.at(-1)?.slice(2);
}

/**
 * Move the highlight to `label` by the rendered label, not by an assumed starting index — the
 * options are `Yes` then `No`, so `No` is one Down away and `Yes` one Up.
 */
async function highlightOption(session: IPtySession, label: 'Yes' | 'No'): Promise<void> {
  if (currentHighlight(session) === label) return;
  await session.press(label === 'No' ? DOWN : UP, new RegExp(`> ${label}\\b`));
}

/** Scenario 1's read steps: /help lists /git, /status stays unclaimed, /git status reads the fixture. */
async function expectReadSteps(session: IPtySession): Promise<void> {
  await run(session, '/help', /Available commands:[\s\S]*\(\/git\)/);

  // The autocomplete popup runs its highlighted entry on Enter — `/status` alone would execute
  // `/statusline`. An argument closes the popup, so the literal `/status` is what submits.
  await run(session, '/status now', /Unknown command "\/status"/);

  const status = await run(session, '/git status', /untracked \(1\): scratch\.log/);
  expect(status).toContain('On branch main');
  expect(status).toMatch(/staged \(1\): greeting\.txt/);
  expect(status).toMatch(/unstaged \(1\): notes\.txt/);
}

/** Scenario 1's diff forms: each reads the fixture, none changes it. */
async function expectDiffForms(session: IPtySession, fixture: IFixture): Promise<void> {
  const unstaged = await run(session, '/git diff', /\+note two/);
  expect(unstaged).not.toContain('+hello world');

  const staged = await run(session, '/git diff --staged', /\+hello world/);
  expect(staged).not.toContain('+note two');

  const onePath = await run(session, '/git diff -- notes.txt', /\+note two/);
  expect(onePath).not.toMatch(/diff --git a\/greeting/);

  const noParent = await run(session, '/git diff HEAD~1', /Unknown revision: HEAD~1/);
  expect(noParent).not.toContain('diff --git');

  const noRevision = await run(session, '/git diff nosuchrev', /Unknown revision: nosuchrev/);
  expect(noRevision).not.toContain('diff --git');

  // A short relative path: a long token wraps in the PTY and splits the line under test.
  const outputPath = join(fixture.repo, 'x');
  const usage = await run(session, '/git diff --output=x', /is not accepted/);
  for (const form of ['--staged', '<rev>', '<a>..<b>', '-- <path>']) expect(usage).toContain(form);
  expect(usage).not.toContain('diff --git');
  expect(existsSync(outputPath)).toBe(false);
}

/** Scenario 2, step 1: a MUST-rule violation is refused before any dialog. */
async function expectSubjectRefusal(session: IPtySession, fixture: IFixture): Promise<void> {
  const refusal = await run(session, '/git commit add greeting', /Commit refused/);
  expect(refusal).toContain('`: `');
  expect(refusal).not.toContain('staged file(s)?');
  expect(commitCount(fixture)).toBe(1);
}

/** Scenario 2, step 2: the confirmation lists exactly the staged file; No commits nothing. */
async function expectCancelOnNo(session: IPtySession, fixture: IFixture): Promise<void> {
  const dialog = await askToCommit(session, 'feat: add greeting');
  expect(dialog).toContain('Message: feat: add greeting');
  expect(dialog).toContain('M greeting.txt');
  expect(dialog).not.toContain('notes.txt');
  expect(dialog).not.toContain('scratch.log');
  await highlightOption(session, 'No');
  await session.press('\r', thenIdle(/Commit cancelled\./));
  expect(commitCount(fixture)).toBe(1);
}

/** Scenario 2, step 3: outer quotes stripped; Yes commits with the short hash reported. */
async function expectCommitOnYes(session: IPtySession): Promise<void> {
  const quoted = await askToCommit(session, '"feat: add greeting"');
  expect(quoted).toContain('Message: feat: add greeting');
  expect(quoted).not.toContain('Message: "feat: add greeting"');
  expect(quoted).toContain('M greeting.txt');
  await highlightOption(session, 'Yes');
  await session.press('\r', thenIdle(/Committed: \[main [0-9a-f]{7}\] feat: add greeting/));
}

/** The fixture repository is not trusted, so the TUI asks first; these scenarios run Restricted. */
async function startRestricted(session: IPtySession): Promise<void> {
  await session.waitFor(/Trust this folder\? \[y\/N\]/);
  await session.submit('n', 'n');
  await session.waitFor(PROMPT);
}

describe('/git through the real binary', () => {
  let fixture: IFixture | undefined;
  let session: IPtySession | undefined;

  beforeEach(() => {
    fixture = undefined;
  });

  afterEach(async () => {
    await session?.disposeAsync();
    session = undefined;
    if (fixture) await removeCliFixture(fixture.root);
    fixture = undefined;
  });

  it('Scenario 1: /help lists /git, /status stays unclaimed, status and every diff form read the fixture', async () => {
    fixture = makeFixture(true);
    session = spawnTui({ projectDir: fixture.repo, homeDir: fixture.home });
    await startRestricted(session);

    await expectReadSteps(session);

    await expectDiffForms(session, fixture);

    expect(await exitTui(session)).toBe(0);
    expect(commitCount(fixture)).toBe(1);
    expect(porcelain(fixture).sort()).toEqual(
      ['M  greeting.txt', ' M notes.txt', '?? scratch.log'].sort(),
    );
  });

  it('Scenario 2: /git commit refuses a bad subject, commits nothing on No, and on Yes commits exactly the staged file', async () => {
    fixture = makeFixture(true);
    session = spawnTui({ projectDir: fixture.repo, homeDir: fixture.home });
    await startRestricted(session);

    await expectSubjectRefusal(session, fixture);
    await expectCancelOnNo(session, fixture);
    await expectCommitOnYes(session);

    expect(await exitTui(session)).toBe(0);
    expect(commitCount(fixture)).toBe(2);
    expect(git(fixture, 'log', '-1', '--format=%s').trim()).toBe('feat: add greeting');
    const stat = git(fixture, 'show', '--stat', '--format=%s', 'HEAD');
    expect(stat).toContain('greeting.txt');
    expect(stat).toContain('1 file changed');
    expect(stat).not.toContain('notes.txt');
    expect(porcelain(fixture).sort()).toEqual([' M notes.txt', '?? scratch.log'].sort());
  });

  it('Scenario 3: with nothing staged, /git commit prints guidance with the counts and commits nothing', async () => {
    fixture = makeFixture(false);
    session = spawnTui({ projectDir: fixture.repo, homeDir: fixture.home });
    await startRestricted(session);

    const guidance = await run(
      session,
      '/git commit feat: nothing to commit',
      /Nothing is staged \(1 unstaged, 1 untracked\)/,
    );
    expect(guidance).toContain('git add');
    expect(guidance).toContain('/shell git add');
    expect(guidance).not.toContain('staged file(s)?');

    expect(await exitTui(session)).toBe(0);
    expect(commitCount(fixture)).toBe(1);
    expect(porcelain(fixture).sort()).toEqual([' M notes.txt', '?? scratch.log'].sort());
  });

  it('Scenario 4: headless /git commit cancels (no confirmation can be asked), exits 1, commits nothing', async () => {
    fixture = makeFixture(true);
    await grantWorkspaceTrust(fixture.repo, fixture.env);
    const env: NodeJS.ProcessEnv = { ...fixture.env, TERM: 'dumb' };
    const result = spawnSync(
      process.execPath,
      [AGENT_BIN, '-p', '/git commit feat: add greeting', '--bare', '--no-session-persistence'],
      { cwd: fixture.repo, env, encoding: 'utf8', timeout: ptyHangBoundMs() },
    );
    const output = `${result.stdout}${result.stderr}`;
    expect(result.status).toBe(1);
    expect(output).toContain('cancelled');
    expect(output).toContain('confirmation');
    expect(output).not.toMatch(/\bYes\b/);
    expect(commitCount(fixture)).toBe(1);
    expect(porcelain(fixture)).toContain('M  greeting.txt');
  });
});
