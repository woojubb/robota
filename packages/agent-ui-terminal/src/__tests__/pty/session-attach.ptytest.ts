/**
 * `the CLI session attach command` end to end on the BUILT binary, in a real terminal: start a supervised
 * session, attach and confirm on the controlling terminal, submit, detach with `/exit`, see it still
 * running, attach again read-only and find the earlier prompt, detach with Ctrl-C, peek from
 * `session view` and land back in the view, then stop it.
 *
 * The provider points at a closed local port, so the submitted turn fails without any network call
 * leaving this machine. `XDG_RUNTIME_DIR` is a short directory so the control socket path fits.
 *
 * Runs under `test:pty` against the built CLI (`pnpm --filter @robota-sdk/agent-cli build` first).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { createIsolatedHome, createPtyEnv } from './isolated-home.js';
import { grantWorkspaceTrust, PROMPT, removeCliFixture } from './pty-driver.js';
import { ptyHangBoundMs, spawnPty } from './spawn-pty.js';

import type { IPtyRunSession } from './spawn-pty.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const AGENT_BIN = join(REPO_ROOT, 'packages/agent-cli/bin/agent.cjs');
/** The last words of the question; what is typed shows right behind them. */
const QUESTION = 'anything else cancels: ';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function agent(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [AGENT_BIN, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: ptyHangBoundMs(),
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function attach(id: string, cwd: string, env: NodeJS.ProcessEnv, observe = false): IPtyRunSession {
  const session = spawnPty({
    command: process.execPath,
    args: [AGENT_BIN, 'session', 'attach', id, ...(observe ? ['--observe'] : [])],
    cwd,
    env,
  });
  cleanups.push(() => session.dispose());
  return session;
}

interface IFixture {
  readonly project: string;
  readonly env: NodeJS.ProcessEnv;
}

/** A project, and a state directory of its own whose provider no request can reach. */
function makeFixture(): IFixture {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'agent-attach-pty-')));
  // `/tmp` rather than the platform temp directory: the control socket path must stay short. Windows
  // names a pipe instead, whose name does not grow with the directory.
  const runtime = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'rsa-'));
  cleanups.push(() => rmSync(project, { recursive: true, force: true }));
  const home = createIsolatedHome();
  const stateRoot = join(runtime, 's');
  cleanups.push(() => removeCliFixture(runtime, stateRoot));
  mkdirSync(stateRoot, { recursive: true });
  writeFileSync(
    join(stateRoot, 'settings.json'),
    JSON.stringify({
      currentProvider: 'anthropic',
      providers: {
        anthropic: {
          type: 'anthropic',
          model: 'claude-test-model',
          apiKey: 'pty-dummy-key',
          baseURL: 'http://127.0.0.1:9',
        },
      },
    }),
    'utf8',
  );
  const env = createPtyEnv({
    HOME: home,
    XDG_RUNTIME_DIR: runtime,
    PRODUCT_USER_STATE_DIR: stateRoot,
    PRODUCT_CACHE_DIR: join(runtime, 'c'),
    PRODUCT_LOG_DIR: join(runtime, 'l'),
  });
  return { project, env };
}

/** Start a background session, which ends with the case, and return its id. */
function startInBackground({ project, env }: IFixture, ...args: string[]): string {
  const started = agent(
    ['session', 'start', '--background', '--name', 'pty-attach', ...args],
    project,
    env,
  );
  expect(started.status, started.stderr).toBe(0);
  const id = /Supervised session: ([0-9a-f-]{36})/u.exec(started.stdout)?.[1];
  if (id === undefined) throw new Error(`The start named no session: ${started.stdout}`);
  cleanups.push(() => {
    agent(['session', 'stop', id], project, env);
  });
  return id;
}

function expectRunning(id: string, { project, env }: IFixture): void {
  const listed = agent(['session', 'list', '--format', 'json'], project, env);
  const { supervised } = JSON.parse(listed.stdout) as {
    supervised: { sessions: { id: string; liveness: string; control: string }[] };
  };
  expect(supervised.sessions).toContainEqual(
    expect.objectContaining({ id, liveness: 'alive', control: 'available' }),
  );
}

describe('the CLI session attach command on the built binary', () => {
  it('attaches, submits, detaches without stopping the session, and re-attaches', async () => {
    const fixture = makeFixture();
    const { project, env } = fixture;
    // Restricted, so that no folder has to be trusted for what this case observes.
    const id = startInBackground(fixture, '--restricted-workspace');

    const drive = attach(id, project, env);
    await drive.waitFor(QUESTION);
    expect(drive.snapshot()).toContain('drive (send prompts, answer its questions)');
    await drive.submit('yes', 'yes');
    await drive.waitFor(PROMPT);
    const sent = await drive.submit('hello from the pty');
    await drive.waitForSince(sent, 'Last turn failed');
    await drive.submit('/exit');
    expect(await drive.expectExit()).toBe(0);

    expectRunning(id, fixture);

    const observe = attach(id, project, env, true);
    await observe.waitFor(QUESTION);
    expect(observe.snapshot()).toContain('observe (read only)');
    await observe.submit('yes', 'yes');
    await observe.waitFor('Observing — read only');
    await observe.waitFor('hello from the pty');
    observe.write('\x03');
    expect(await observe.expectExit()).toBe(0);
    expectRunning(id, fixture);

    // From the session view: peek at the row, confirm there, detach, and land back in the view.
    const view = spawnPty({
      command: process.execPath,
      args: [AGENT_BIN, 'session', 'view'],
      cwd: project,
      env,
    });
    cleanups.push(() => view.dispose());
    await view.waitFor('a Attach  p Peek');
    await view.press('p', 'to observe (read only)?');
    await view.press('y', 'Observing — read only');
    await view.waitFor('hello from the pty');
    // The row is drawn once the view takes keys.
    await view.press('\x1d', /Background sessions across projects[\s\S]*pty-attach/);
    view.write('q');
    expect(await view.expectExit()).toBe(0);

    expect(agent(['session', 'stop', id], project, env).status).toBe(0);
  });

  // On Windows the start runs out of its 20 seconds: for a trusted repository the SDK the CLI is pinned
  // to starts git some 200 times, and there each one opens a console of its own. The skip goes when that pin
  // moves to a release that asks git once for an identity.
  it.skipIf(process.platform === 'win32')(
    'starts in a repository that was trusted on the terminal',
    async () => {
      const fixture = makeFixture();
      const { project, env } = fixture;
      execFileSync('git', ['init', '-q'], { cwd: project, env });
      await grantWorkspaceTrust(project, env);
      const id = startInBackground(fixture);
      expectRunning(id, fixture);
      expect(agent(['session', 'stop', id], project, env).status).toBe(0);
    },
  );
});
