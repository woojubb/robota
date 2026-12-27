/**
 * `scripts/dev/agent` is the one executable that runs the repo's CLI from source: `pnpm cli:dev` runs it,
 * the browser GUI starts its sidecar with it, and the desktop app gets it as `PRODUCT_GUI_SIDECAR_CMD`,
 * which is spawned as a bare command (no shell, no interpreter). It must therefore be directly executable
 * and answer as this checkout's CLI, not as some `the product` on PATH.
 */

import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, describe, expect, it, onTestFinished } from 'vitest';

import { WebSocket } from 'ws';
import { followFrames } from './helpers/socket-frames.js';
import { installDesktopFixture } from './helpers/desktop-fixture.js';
import { prepareDesktopComputerUse } from '../desktop-computer-use.js';
import { startDesktopComputerUse } from '../desktop-computer-use-runtime.js';
import { noStartDeadline } from './helpers/start-deadline.js';
import { respond, type WireRequest } from './helpers/provider-wire-fixture.js';
import { approveTestWorkspaceCommand } from './helpers/approve-test-workspace.js';
import { createBuiltInBinaryRuntime } from './helpers/product-runtime.js';
import { SOURCE_CLI, endSourceRuns, runSource, spawnSourceRun } from './helpers/source-run.js';
import { removeTestHome } from './helpers/test-home.js';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const launcher = path.join(repoRoot, 'scripts', 'dev', 'agent');
const home = mkdtempSync(path.join(tmpdir(), 'test-product-launcher-'));

function launcherEnvironment(userHome: string): Record<string, string> & { HOME: string } {
  const environment = Object.fromEntries(
    ['PATH', 'SystemRoot', 'SYSTEMROOT', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL'].flatMap(
      (key) => (process.env[key] === undefined ? [] : [[key, process.env[key]!]]),
    ),
  );
  return { ...environment, HOME: userHome };
}

afterEach(endSourceRuns);
afterAll(() => rmSync(home, { recursive: true, force: true }));

// The launcher is a POSIX shell script; Windows has no program to start it with.
const startsByLauncher = process.platform !== 'win32';

describe('scripts/dev/agent', () => {
  it.runIf(startsByLauncher)('is executable as a bare command', () => {
    expect(() => accessSync(launcher, constants.X_OK)).not.toThrow();
  });

  // A signal sent to the launcher then reaches the CLI, and the CLI's own exit is the answer.
  it.runIf(startsByLauncher)("becomes this checkout's CLI, in its own process", async () => {
    const { version } = JSON.parse(
      readFileSync(path.join(repoRoot, 'packages', 'agent-cli', 'package.json'), 'utf8'),
    ) as { version: string };
    const reportPid = path.join(home, 'report-pid.cjs');
    writeFileSync(reportPid, "process.stderr.write('pid ' + process.pid + '\\n');\n");
    const run = spawnSourceRun(launcher, ['--version'], {
      cwd: home,
      env: { ...launcherEnvironment(home), NODE_OPTIONS: `--require ${JSON.stringify(reportPid)}` },
    });
    const result = await run.ended;

    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(`robota ${version}`);
    expect(result.stderr).toContain(`pid ${run.child.pid}\n`);
  });

  it('connects a private desktop runtime after trust and ends it when the owner disconnects', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'test-product-computer-'));
    const userHome = path.join(root, 'home');
    onTestFinished(() => removeTestHome(root, createBuiltInBinaryRuntime(userHome)));
    const cwd = path.join(root, 'workspace');
    const env = launcherEnvironment(userHome);
    mkdirSync(cwd);
    mkdirSync(userHome);
    expect(spawnSync('git', ['init', '--quiet'], { cwd, env }).status).toBe(0);
    const selection = prepareDesktopComputerUse(installDesktopFixture(root));
    const [command, prefix] = startsByLauncher ? [launcher, []] : [process.execPath, SOURCE_CLI];
    const owner = new AbortController();
    onTestFinished(() => owner.abort());
    const options = {
      command, prefix, cwd, env, owner: owner.signal, deadline: noStartDeadline(),
      args: selection.arguments('observe'),
    };
    await expect(startDesktopComputerUse({
      ...options, command: process.execPath,
      prefix: ['-e', 'console.error("WebSocket listening on ws://127.0.0.1:9876")', '--'],
    })).rejects.toThrow('could not start');
    const trust = await approveTestWorkspaceCommand(command, cwd, env, prefix);
    expect(trust.code, trust.stderr).toBe(0);
    const runtime = await startDesktopComputerUse(options);
    expect(runtime.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]{64}$/u);
    const socket = new WebSocket(runtime.url, { origin: 'file://' });
    try {
      const frames = followFrames(socket);
      await once(socket, 'open');
      socket.send(JSON.stringify({ type: 'get-settings', requestId: 'desktop' }));
      const answer = await frames.first((frame) => frame.requestId === 'desktop');
      expect(answer).toMatchObject({
        type: 'settings',
        settings: {
          mcp: { servers: [{ id: 'computer-use', status: 'connected', toolNames: ['computer-use__desktop_snapshot'] }] },
        },
      });
      const disconnected = once(socket, 'close');
      owner.abort();
      await disconnected;
    } finally {
      owner.abort();
      socket.terminate();
      await runtime.closed;
    }
  });

  // On Windows the CLI is started with the command the launcher runs.
  it('completes a prompt and slash command with user Claude domain permissions', async () => {
    const [command, prefix] = startsByLauncher ? [launcher, []] : [process.execPath, SOURCE_CLI];
    const root = mkdtempSync(path.join(tmpdir(), 'test-product-launcher-session-'));
    const userHome = path.join(root, 'home');
    onTestFinished(() => removeTestHome(root, createBuiltInBinaryRuntime(userHome)));
    const workspace = path.join(root, 'workspace');
    const environment = launcherEnvironment(userHome);
    const state = path.join(userHome, '.robota');
    const requests: WireRequest[] = [];
    let serverFailure: unknown;
    const server = createServer(async (request, response) => {
      try {
        if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
          throw new Error(`Unexpected provider request: ${request.method} ${request.url}`);
        }
        let raw = '';
        for await (const chunk of request) raw += String(chunk);
        const wire = JSON.parse(raw) as WireRequest;
        requests.push(wire);
        respond(
          'openai',
          response,
          wire.stream === true,
          requests.length,
          undefined,
          'LAUNCHER_PROMPT_OK',
        );
      } catch (error) {
        serverFailure = error;
        response.writeHead(500).end('Provider fixture failed');
      }
    });
    onTestFinished(() => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const run = (args: string[]) =>
      runSource(command, [...prefix, ...args], { cwd: workspace, env: environment });
    mkdirSync(workspace, { recursive: true });
    mkdirSync(path.join(userHome, '.claude'), { recursive: true });
    mkdirSync(state, { recursive: true });
    const git = spawnSync('git', ['init', '--quiet'], {
      cwd: workspace,
      env: environment,
      encoding: 'utf8',
    });
    expect(git.status, git.stderr).toBe(0);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing provider fixture port');
    writeFileSync(
      path.join(state, 'settings.json'),
      JSON.stringify({
        currentProvider: 'openai',
        providers: {
          openai: {
            type: 'openai',
            model: 'fixture-model',
            apiKey: 'unused-fixture-key',
            baseURL: `http://127.0.0.1:${address.port}/v1`,
            options: { apiSurface: 'chat-completions' },
          },
        },
      }),
    );
    writeFileSync(
      path.join(userHome, '.claude', 'settings.json'),
      JSON.stringify({
        permissions: {
          allow: [
            'github.com',
            'docs.anthropic.com',
            'www.npmjs.com',
            'raw.githubusercontent.com',
            'hono.dev',
            'vercel.com',
          ].map((domain) => `WebFetch(domain:${domain})`),
        },
      }),
    );
    const trust = await approveTestWorkspaceCommand(command, workspace, environment, prefix);
    expect(trust.code, trust.stderr).toBe(0);
    expect(trust.stdout).toContain('Workspace trust: trusted');

    const prompt = 'Verify the launcher normal prompt.';
    const normal = await run(['-p', prompt, '--output-format', 'json']);
    const diagnostics = `Provider requests: ${requests.length}\n${normal.stdout}\n${normal.stderr}`;
    expect(normal.status, diagnostics).toBe(0);
    expect(serverFailure).toBeUndefined();
    expect(JSON.parse(normal.stdout.trim())).toMatchObject({
      type: 'result',
      subtype: 'success',
      result: 'LAUNCHER_PROMPT_OK',
    });
    expect(
      requests.some((request) =>
        request.messages.some(
          (message) => message.role === 'user' && String(message.content).includes(prompt),
        ),
      ),
    ).toBe(true);

    const count = requests.length;
    const slash = await run(['-p', '/help', '--output-format', 'json']);
    expect(slash.status, slash.stderr).toBe(0);
    const help = JSON.parse(slash.stdout.trim()) as {
      type: string;
      subtype: string;
      result: string;
    };
    expect(help).toMatchObject({ type: 'result', subtype: 'success' });
    expect(help.result).toContain('(/help)');
    expect(requests).toHaveLength(count);
    expect(serverFailure).toBeUndefined();
  });
});
