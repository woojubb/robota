/**
 * `acp` and `mcp serve` end when their client goes away, whatever a hook of the user's still does:
 * the waits for the session and for the client to read are bounded, what is left behind is said on
 * stderr, and the exit is the one of a normal close. Each case runs the real CLI in a process of its own on the SDK of this
 * checkout, whose session waits for its hooks. The hook holds until the test ends it, and the test
 * holds the timer of the bounds, so nothing here depends on how long anything takes.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, onTestFinished } from 'vitest';

import {
  createBuiltInBinaryEnvironment,
  createBuiltInBinaryRuntime,
} from './helpers/product-runtime.js';
import { endChild } from './helpers/real-runtime.js';
import { WORKSPACE_SDK_CLI } from './helpers/source-run.js';
import { makeCanonicalTempDir } from './helpers/temporary-directory.js';
import { removeTestHome, startTestHomeBroker } from './helpers/test-home.js';
import { unlessEnded } from './helpers/unless-ended.js';

/** What a case uses of `openChildBeacon`, taken from the SDK of this checkout as the CLI of a case is. */
interface IHookBeacon {
  readonly program: string;
  /** The next process that runs the program; `answers` settles once it has said it still runs. */
  next(): Promise<{ answers(): Promise<void> }>;
  close(): Promise<void>;
}
const beaconSource = new URL('../../../agent-core/src/testing/child-beacon.ts', import.meta.url)
  .href;
const { openChildBeacon } = (await import(/* @vite-ignore */ beaconSource)) as {
  openChildBeacon(): Promise<IHookBeacon>;
};

const HELD_SHUTDOWN_CLI = [
  ...WORKSPACE_SDK_CLI.slice(0, -1),
  fileURLToPath(new URL('./helpers/held-shutdown-cli.ts', import.meta.url)),
];
/**
 * A hook runs in the workspace, which Windows does not remove while a process works in it. The hook
 * and the shell around it, whose end nobody announces, have left it when the test hears of the hook.
 */
const HOOK_COMMAND =
  process.platform === 'win32'
    ? "[Environment]::CurrentDirectory = '\\'; node hook.cjs"
    : 'node hook.cjs';
const LEAVE_THE_WORKSPACE = "process.chdir('/');\n";
const replayLog = fileURLToPath(new URL('./e2e/fixtures/tool-call.jsonl', import.meta.url));

interface IJsonRpcAnswer {
  readonly id?: number;
  readonly result?: Record<string, unknown>;
  readonly error?: unknown;
}

/** One client of one server process, whose hook on `event` holds until the test ends it. */
async function serveWithHeldHook(
  mode: readonly string[],
  event: 'Stop' | 'SessionEnd',
  environment: Readonly<Record<string, string>> = {},
) {
  const scratch = makeCanonicalTempDir('robota-held-hook-');
  const home = join(scratch, 'home');
  const workspace = join(scratch, 'workspace');
  const runtime = createBuiltInBinaryRuntime(home);
  onTestFinished(() => removeTestHome(scratch, runtime));
  const beacon = await openChildBeacon();
  onTestFinished(() => beacon.close());
  mkdirSync(join(home, '.robota'), { recursive: true });
  writeFileSync(
    join(home, '.robota', 'settings.json'),
    JSON.stringify({
      currentProvider: 'anthropic',
      // Boots the CLI; --session-log swaps in the replay provider so the key is never used.
      providers: { anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'unused' } },
      hooks: { [event]: [{ matcher: '', hooks: [{ type: 'command', command: HOOK_COMMAND }] }] },
    }),
  );
  execFileSync('git', ['init', '--quiet', workspace]);
  writeFileSync(join(workspace, 'hook.cjs'), LEAVE_THE_WORKSPACE + beacon.program);
  await startTestHomeBroker(home, runtime);

  const child = spawn(
    process.execPath,
    [...HELD_SHUTDOWN_CLI, ...mode, '--restricted-workspace', '--session-log', replayLog],
    {
      cwd: workspace,
      env: { ...createBuiltInBinaryEnvironment(home), ...environment },
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    },
  );
  onTestFinished(() => endChild(child));
  let stderr = '';
  child.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const ended = new Promise<number | null>((resolve) => child.once('close', resolve));
  /** Resolves with what the process says when it has come to `step`: see `held-shutdown-cli.ts`. */
  const reached = (step: 'limit' | 'closing'): Promise<unknown> =>
    unlessEnded(
      new Promise((resolve) => {
        child.on('message', (said) => (said as { at?: string }).at === step && resolve(said));
      }),
      ended,
    );
  const limit = reached('limit');
  limit.catch(() => undefined);

  let received = '';
  const answers: IJsonRpcAnswer[] = [];
  const waiting = new Map<number, (answer: IJsonRpcAnswer) => void>();
  const read = (chunk: Buffer): void => {
    received += chunk.toString();
    const lines = received.split('\n');
    received = lines.pop() ?? '';
    for (const line of lines) {
      const answer = JSON.parse(line) as IJsonRpcAnswer;
      answers.push(answer);
      if (answer.id !== undefined) waiting.get(answer.id)?.(answer);
    }
  };
  child.stdout!.on('data', read);
  const send = (message: Record<string, unknown>): void =>
    void child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let lastId = 0;

  return {
    child,
    workspace,
    answers,
    stderr: () => stderr,
    /** Resolves with the first match of `pattern` in what the process says on stderr. */
    said: (pattern: RegExp): Promise<void> =>
      unlessEnded(
        new Promise((resolve) => {
          const look = (): void => void (pattern.test(stderr) && resolve());
          child.stderr!.on('data', look);
          look();
        }),
        ended,
      ),
    async initialize(): Promise<void> {
      await this.request('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'held-hook', version: '1' },
      });
      send({ method: 'notifications/initialized' });
    },
    /** Sends a request without waiting for its answer. */
    post(method: string, params: Record<string, unknown>): number {
      lastId += 1;
      send({ id: lastId, method, params });
      return lastId;
    },
    async request(
      method: string,
      params: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
      const id = lastId + 1;
      const answered = new Promise<IJsonRpcAnswer>((resolve) => waiting.set(id, resolve));
      this.post(method, params);
      const answer = await unlessEnded(answered, ended);
      expect(answer.error, stderr).toBeUndefined();
      return answer.result ?? {};
    },
    hookStarted: () => unlessEnded(beacon.next(), ended),
    /** The client closes its end; resolves with the limit once the process waits for the session. */
    goAway(): Promise<unknown> {
      child.stdin!.end();
      return limit;
    },
    reached,
    /** What the process waits for has come: the limit of that wait has passed, or its resource has closed. */
    goOn(): void {
      child.send('go on');
    },
    ended,
  };
}

const LEFT = /: left session [\w-]+ before its shutdown had finished, after 5 seconds\./u;
const LEFT_UNREAD = 'MCP: left output its client had not read after 5 seconds.\n';

describe('a server mode whose client went away', () => {
  it('mcp serve leaves a slow Stop hook and exits as after a normal close', async () => {
    const server = await serveWithHeldHook(['mcp', 'serve'], 'Stop');
    await server.initialize();
    const turn = await server.request('tools/call', {
      name: 'robota_submit',
      arguments: { prompt: 'read the probe file' },
    });
    expect(JSON.stringify(turn)).toContain('TURN_COMPLETE');
    const hook = await server.hookStarted();

    expect(await server.goAway()).toEqual({ at: 'limit', delayMs: 5000 });
    server.goOn();
    expect(await server.ended).toBe(0);

    expect(server.stderr()).toMatch(new RegExp(`^MCP${LEFT.source}`, 'mu'));
    // The process did not wait for it.
    await hook.answers();
  });

  /**
   * A client that has stopped reading while more answers than a pipe holds are on their way to it.
   * They are written by the time its turn ends: the server has their requests first and answers
   * them from memory, while the turn, asked for after them, reads a file and starts the hook.
   */
  async function serveUnreadAnswers(environment: Readonly<Record<string, string>> = {}) {
    const server = await serveWithHeldHook(['mcp', 'serve'], 'Stop', environment);
    await server.initialize();
    server.child.stdout!.pause();
    const unread = Array.from({ length: 200 }, () => server.post('tools/list', {}));
    server.post('tools/call', {
      name: 'robota_submit',
      arguments: { prompt: 'read the probe file' },
    });
    await server.hookStarted();
    return { server, unread };
  }

  it('mcp serve hands over what it has written before it exits', async () => {
    const { server, unread } = await serveUnreadAnswers();
    await server.goAway();
    const waitsForItsClient = server.reached('limit');
    server.goOn();
    await server.said(LEFT);
    await waitsForItsClient;
    server.child.stdout!.resume();

    expect(await server.ended).toBe(0);
    expect(server.stderr()).not.toContain(LEFT_UNREAD);
    const answered = new Set(server.answers.map((answer) => answer.id));
    expect(unread.filter((id) => !answered.has(id))).toEqual([]);
  });

  it('mcp serve leaves a client that keeps the pipe and does not read', async () => {
    const { server } = await serveUnreadAnswers();
    await server.goAway();
    const waitsForItsClient = server.reached('limit');
    server.goOn();
    expect(await waitsForItsClient).toEqual({ at: 'limit', delayMs: 5000 });
    // The pipe closes for the test only once it is read, so the end of the process is its 'exit'.
    const exited = new Promise((resolve) => server.child.once('exit', resolve));
    server.goOn();

    expect(await exited).toBe(0);
    server.child.stdout!.destroy();
    await server.ended;
    expect(server.stderr()).toContain(LEFT_UNREAD);
  });

  it('mcp serve exits the same when the client no longer takes that', async () => {
    const { server } = await serveUnreadAnswers();
    await server.goAway();
    server.child.stdout!.destroy();

    server.goOn();
    expect(await server.ended).toBe(0);
  });

  it('mcp serve leaves a client that reads neither its answers nor its notices', async () => {
    const { server } = await serveUnreadAnswers({ FULL_STDERR: '1' });
    server.child.stderr!.pause();
    expect(await server.goAway()).toEqual({ at: 'limit', delayMs: 5000 });
    const waitsForItsClient = server.reached('limit');
    server.goOn();
    await waitsForItsClient;
    const exited = new Promise((resolve) => server.child.once('exit', resolve));
    server.goOn();

    expect(await exited).toBe(0);
  });

  it('mcp serve that fails hands over its answers, then the reason', async () => {
    const { server, unread } = await serveUnreadAnswers({ FULL_STDERR: '1' });
    server.child.stderr!.pause();
    const waitsForItsSession = server.reached('limit');
    // No message of the protocol: the carrier gives up on it.
    server.child.stdin!.write('{}\n');
    await waitsForItsSession;
    const waitsForItsClient = server.reached('limit');
    server.goOn();
    await waitsForItsClient;
    const waitsForItsStarter = server.reached('limit');
    server.child.stdout!.resume();
    await waitsForItsStarter;
    server.child.stderr!.resume();

    expect(await server.ended).toBe(1);
    const answered = new Set(server.answers.map((answer) => answer.id));
    expect(unread.filter((id) => !answered.has(id))).toEqual([]);
    expect(server.stderr()).toMatch(/"code": "invalid_/u);
    expect(server.stderr()).not.toContain(LEFT_UNREAD);
  });

  it('mcp serve closes what the run holds, though nobody takes its notices any more', async () => {
    const server = await serveWithHeldHook(['mcp', 'serve'], 'SessionEnd', { HELD_RESOURCE: '1' });
    await server.initialize();
    await server.goAway();
    await server.hookStarted();
    const closing = server.reached('closing');
    server.child.stdout!.destroy();
    server.child.stderr!.destroy();

    server.goOn();
    await closing;
    server.goOn();

    expect(await server.ended).toBe(0);
  });

  it('mcp serve leaves a slow SessionEnd hook the same way', async () => {
    const server = await serveWithHeldHook(['mcp', 'serve'], 'SessionEnd');
    await server.initialize();

    expect(await server.goAway()).toEqual({ at: 'limit', delayMs: 5000 });
    const hook = await server.hookStarted();
    server.goOn();
    expect(await server.ended).toBe(0);

    expect(server.stderr()).toMatch(new RegExp(`^MCP${LEFT.source}`, 'mu'));
    await hook.answers();
  });

  /**
   * A client that closes its reading end while it is served and keeps the other one open: the write
   * that fails is all the process hears of it.
   */
  async function closeReadingEnd(
    server: Awaited<ReturnType<typeof serveWithHeldHook>>,
  ): Promise<void> {
    const closed = new Promise((resolve) => server.child.stdout!.once('close', resolve));
    server.child.stdout!.destroy();
    await closed;
  }

  it('mcp serve ends as after a normal close when its client reads no more answers', async () => {
    const server = await serveWithHeldHook(['mcp', 'serve'], 'Stop');
    await server.initialize();
    await closeReadingEnd(server);
    server.post('tools/list', {});

    expect(await server.ended).toBe(0);
    expect(server.child.stdin!.writableEnded).toBe(false);
    expect(server.stderr()).not.toMatch(/^(?:write|MCP:) /mu);
  });

  it('acp ends as after a normal close when its editor reads no more answers', async () => {
    const editor = await serveWithHeldHook(['acp'], 'Stop');
    await editor.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    await closeReadingEnd(editor);
    // The answer, and the update after it with the commands the editor may offer.
    editor.post('session/new', { cwd: editor.workspace, mcpServers: [] });

    expect(await editor.ended).toBe(0);
    expect(editor.child.stdin!.writableEnded).toBe(false);
    expect(editor.stderr()).not.toMatch(/^(?:write|ACP:?) /mu);
  });

  it('acp leaves a slow Stop hook and exits as after a normal close', async () => {
    const editor = await serveWithHeldHook(['acp'], 'Stop');
    await editor.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await editor.request('session/new', {
      cwd: editor.workspace,
      mcpServers: [],
    });
    expect(
      await editor.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'read the probe file' }],
      }),
    ).toEqual({ stopReason: 'end_turn' });
    const hook = await editor.hookStarted();

    expect(await editor.goAway()).toEqual({ at: 'limit', delayMs: 5000 });
    editor.goOn();
    expect(await editor.ended).toBe(0);

    expect(editor.stderr()).toMatch(new RegExp(`^ACP${LEFT.source}`, 'mu'));
    await hook.answers();
  });
});
