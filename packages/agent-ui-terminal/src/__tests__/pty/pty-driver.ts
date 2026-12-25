/**
 * PTY TUI driver.
 *
 * Built-CLI convenience over the shared `spawnPty` harness: spawns the built CLI in
 * a real pseudo-terminal so Ink renders exactly as in a user terminal. Test-only; lives in a
 * dedicated vitest project (*.ptytest.ts).
 */

import { execFile } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { ptyHangBoundMs, spawnPty } from './spawn-pty.js';
import { fixtureProductEnvironment } from './isolated-home.js';

import type { IPtyRunSession } from './spawn-pty.js';

const AGENT_PACKAGE = resolve(__dirname, '../../../../agent-cli');
const AGENT_BIN = join(AGENT_PACKAGE, 'bin/agent.cjs');

/**
 * The composer, empty and taking keys. It is not drawn while the app starts or while a dialog has the
 * keys, so after either it says that what is typed now reaches the composer.
 */
export const PROMPT = /Type a message or \/help/;

/**
 * `answer`, and the composer drawn after it. The composer stays drawn while the model answers, so this
 * does not say that a turn is over, and `answer` may still be the streamed text: see {@link thenIdle}.
 */
export function thenPrompt(answer: RegExp): RegExp {
  return new RegExp(`(?:${answer.source})[\\s\\S]*${PROMPT.source}`, answer.flags);
}

/**
 * `answer`, and then the composer above an idle status line: the turn or command is over and what it
 * recorded is in the transcript. The status names the running turn from before its first word until its
 * history is committed. Screen-reader mode draws no such status.
 */
export function thenIdle(answer: RegExp): RegExp {
  return new RegExp(`${thenPrompt(answer).source}[\\s\\S]*\\bIdle\\b`, answer.flags);
}

/**
 * The Escape key. Alone it becomes a key only once nothing has followed it, so send it with `press`,
 * which keeps the next key back until the terminal shows what Escape did.
 */
export const ESCAPE = '\x1b';

/**
 * Escape and Enter as a terminal that reports keys unambiguously sends them: each is a key at once,
 * whatever arrives with it, so another key can be sent behind it in a known order.
 */
export const REPORTED_ESCAPE = '\x1b[27u';
export const REPORTED_ENTER = '\x1b[13u';

/** What the app writes before and after every frame. */
export const FRAME_START = '\x1b[?2026h';
export const FRAME_END = '\x1b[?2026l';

/** The frames of a raw transcript that have arrived whole. */
export function completeFrames(raw: string): string[] {
  const ended = raw.split(FRAME_END).slice(0, -1);
  return ended.map((written) => written.slice(written.lastIndexOf(FRAME_START)));
}

/**
 * Grant workspace trust to `cwd` the way a person does. `trust --yes` asks on the terminal and
 * refuses without one, so the question is answered through a PTY.
 */
export async function grantWorkspaceTrust(cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
  const session = spawnPty({
    command: process.execPath,
    args: [AGENT_BIN, 'trust', '--yes'],
    cwd,
    env,
  });
  try {
    await session.waitFor('Trust this exact folder? [y/N]');
    // Line input echoes what is typed, right behind the question.
    await session.submit('y', 'y');
    const code = await session.expectExit();
    if (code !== 0) throw new Error(`trust --yes exited ${code}\n${session.snapshot()}`);
  } finally {
    session.dispose();
  }
}

/**
 * Signal the PTY child and await its ACTUAL exit before the caller removes the project dir.
 * `dispose()` sends SIGTERM (then SIGKILL after the grace window) but returns synchronously;
 * `expectExit()` resolves once the child has exited and **throws** if it never does.
 * Awaiting this closes the race where a dying child writes under the selected state root between
 * `rmSync`'s readdir and rmdir. A child that refuses to die fails the test loudly — the exit is awaited
 * at the source, never masked by a removal fallback.
 * Extracted so the compose is unit-testable with a fake session.
 */
export async function killAndAwaitExit(
  session: Pick<IPtyRunSession, 'dispose' | 'expectExit'>,
): Promise<void> {
  session.dispose();
  await session.expectExit();
}

/** Asks the broker of the state directory it is given to stop; the answer comes once the broker holds nothing. */
const STOP_BROKER = `
const { requestWorkspaceRootBroker, workspaceRootBrokerEndpoint } = require('@robota-sdk/agent-local-host');
const [stateDir, timeoutMs] = process.argv.slice(1);
requestWorkspaceRootBroker(
  workspaceRootBrokerEndpoint(stateDir), { op: 'stop' }, undefined, { timeoutMs: Number(timeoutMs) },
).then(({ status }) => {
  if (status !== 'stopped') throw new Error('The broker answered ' + status + '.');
}).catch((error) => {
  // No start got as far as a broker, or it has ended.
  if (error.code !== 'ENOENT' && error.code !== 'ECONNREFUSED') throw error;
});
`;

/**
 * Remove a fixture whose state directory a start of the CLI has used. A start leaves a detached broker
 * for that state, which ends first: Windows removes no file a process holds open, and elsewhere the
 * broker would outlive its state. Only the CLI knows where its broker listens, so the request runs as a
 * program of the CLI's package, on the build the binary came from.
 */
export async function removeCliFixture(
  root: string,
  stateDir: string = join(root, 'home', 'state'),
): Promise<void> {
  await promisify(execFile)(
    process.execPath,
    ['-e', STOP_BROKER, stateDir, String(ptyHangBoundMs())],
    { cwd: AGENT_PACKAGE },
  );
  rmSync(root, { recursive: true, force: true });
}

/** Driving session for a built-CLI PTY run. */
export interface IPtySession extends IPtyRunSession {
  /**
   * Teardown that awaits ACTUAL child exit ({@link killAndAwaitExit}). Await this before removing the
   * project dir ({@link removeCliFixture}), so the dying child cannot write under the selected state
   * root between the removal's readdir and rmdir.
   */
  disposeAsync(): Promise<void>;
}

export interface ISpawnTuiOptions {
  /** Project cwd. The fixture provider profile lives in the isolated user HOME. */
  projectDir: string;
  /** Isolated HOME directory. */
  homeDir: string;
  cols?: number;
  rows?: number;
  /** Extra CLI args appended after the binary (e.g. `['--session-log', path]`). */
  args?: readonly string[];
  /**
   * Extra environment variables merged over the driver's minimal base env
   * (e.g. `{ NO_COLOR: '1' }` for the no-color scenario). The base stays
   * explicit — real provider keys are never inherited into PTY runs.
   */
  env?: Readonly<Record<string, string>>;
}

/** Leave with `/exit`, answering its question with the Yes it opens on. */
export async function exitTui(session: IPtySession): Promise<number> {
  const asked = await session.submit('/exit');
  await session.waitForSince(asked, /Exit the session\?[\s\S]*> Yes/);
  session.write('\r');
  return session.expectExit();
}

export function writeTuiProviderSettings(projectDir: string): void {
  // A capabilityless built CLI is Restricted and must not read project settings. PTY
  // fixtures therefore configure the host-owned user layer under the same isolated HOME that
  // `spawnTui` derives from the fixture root.
  const settingsDir = join(projectDir, 'home', 'state');
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(
    join(settingsDir, 'settings.json'),
    JSON.stringify({
      currentProvider: 'anthropic',
      providers: {
        // Boot/slash/exit make zero model calls — the key is never used.
        anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'pty-dummy-key' },
      },
    }),
    'utf8',
  );
}

export function spawnTui(options: ISpawnTuiOptions): IPtySession {
  mkdirSync(options.homeDir, { recursive: true });

  // An explicit session name suppresses LLM auto-naming, which fires a provider call on the first
  // user message — with a replay/scripted provider that call silently CONSUMES the next recorded
  // response and desyncs the fixture (lesson 2026-07-02). Tests that assert naming pass their own.
  const args = options.args ?? [];
  const namedArgs = args.includes('--name') ? args : [...args, '--name', 'pty-fixture'];

  const session: IPtyRunSession = spawnPty({
    command: process.execPath,
    // The update check asks the npm registry, whose answer is not the code under test.
    args: [AGENT_BIN, ...namedArgs, '--disable-update-check'],
    cwd: options.projectDir,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: options.homeDir,
      TERM: 'xterm-256color',
      ...fixtureProductEnvironment(options.homeDir),
      // Never inherit real provider keys into PTY runs.
      ...(options.env ?? {}),
    },
    ...(options.cols !== undefined ? { cols: options.cols } : {}),
    ...(options.rows !== undefined ? { rows: options.rows } : {}),
  });

  return { ...session, disposeAsync: () => killAndAwaitExit(session) };
}
