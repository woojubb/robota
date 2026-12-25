/**
 * Print mode, `acp` and `mcp serve` over stdio, run from source as another program would start them,
 * in a state root where secure conversations are on: the keyring file and the conversation mode
 * choice a `secure setup` and `secure enable` leave. Each is a writer that never unlocks, so each
 * starts, answers on its stdio, seals what it writes to the keyring and never asks for a passphrase.
 * The replay provider answers from a recorded log, so no model or key is involved.
 */

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { client, ndJsonStream } from '@agentclientprotocol/sdk';
import { Client } from '@modelcontextprotocol/client';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  createBuiltInBinaryEnvironment,
  createBuiltInBinaryRuntime,
} from './helpers/product-runtime.js';
import { enableSecureConversations } from './helpers/secure-product-state.js';
import { endSourceRuns, runSource, spawnSourceRun } from './helpers/source-run.js';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const launcher = path.join(repoRoot, 'scripts', 'dev', 'agent');
const replayLog = fileURLToPath(new URL('./e2e/fixtures/cross-fidelity.jsonl', import.meta.url));
const ANSWER = 'CROSS_FIDELITY_OK';
// The SDK's own request limit is shorter than a slow start from source; the test's limit bounds it.
const NO_REQUEST_DEADLINE = { timeout: 2 ** 31 - 1 };
const PROMPT = 'PROMPT-CANARY-secure-source-run-4d2a';

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'robota-secure-run-')));
const home = path.join(scratch, 'home');
const repo = path.join(scratch, 'repo');
const state = path.join(home, '.robota');
const sessions = path.join(state, 'secure-v1', 'sessions');

beforeAll(async () => {
  mkdirSync(state, { recursive: true });
  writeFileSync(
    path.join(state, 'settings.json'),
    JSON.stringify({
      currentProvider: 'anthropic',
      // Boots the CLI; --session-log swaps in the replay provider so the key is never used.
      providers: {
        anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'dummy-key' },
      },
    }),
  );
  execFileSync('git', ['init', '--quiet', repo], { env: { ...process.env, HOME: home } });
  await enableSecureConversations(createBuiltInBinaryRuntime(home));
});

afterEach(endSourceRuns);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Every session record sealed in the user's store, with its bytes. */
function records(): Buffer[] {
  if (!existsSync(sessions)) return [];
  return readdirSync(sessions)
    .filter((name) => /^session_.*\.json$/u.test(name))
    .map((name) => readFileSync(path.join(sessions, name)));
}

function expectSealed(record: Buffer): void {
  expect(record.subarray(0, 4).toString('latin1')).toBe('RSL1');
  expect(record.includes(Buffer.from(PROMPT))).toBe(false);
  expect(record.includes(Buffer.from(ANSWER))).toBe(false);
}

function clearRecords(): void {
  rmSync(path.join(state, 'secure-v1'), { recursive: true, force: true });
}

const COMMON = ['--session-log', replayLog, '--restricted-workspace', '--disable-update-check'];

// The product refuses secure conversations on Windows, so no surface starts in them there.
describe.runIf(process.platform !== 'win32')(
  'print mode in secure conversations, from source',
  () => {
    it('answers, exits 0, seals its record and never asks for a passphrase', async () => {
      clearRecords();
      const run = await runSource(launcher, ['-p', PROMPT, ...COMMON], {
        cwd: repo,
        env: createBuiltInBinaryEnvironment(home),
      });

      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain(ANSWER);
      expect(`${run.stdout}${run.stderr}`).not.toMatch(/passphrase/iu);
      const sealed = records();
      expect(sealed).toHaveLength(1);
      expectSealed(sealed[0]!);
    });

    it('answers with --no-session-persistence and writes no record', async () => {
      clearRecords();
      const run = await runSource(launcher, ['-p', PROMPT, '--no-session-persistence', ...COMMON], {
        cwd: repo,
        env: createBuiltInBinaryEnvironment(home),
      });

      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain(ANSWER);
      expect(records()).toHaveLength(0);
    });
  },
);

// The product refuses secure conversations on Windows, so no surface starts in them there.
describe.runIf(process.platform !== 'win32')('acp in secure conversations, from source', () => {
  it('completes the handshake and a prompt, seals the session and exits when the editor leaves', async () => {
    clearRecords();
    const run = spawnSourceRun(launcher, ['acp', ...COMMON], {
      cwd: repo,
      env: createBuiltInBinaryEnvironment(home),
    });
    const { child } = run;
    const editor = client({ name: 'secure-source-run' }).connect(
      ndJsonStream(
        Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
        Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      ),
    );
    try {
      await expect(
        run.whileRunning(editor.agent.request('initialize', { protocolVersion: 1 })),
      ).resolves.toMatchObject({ protocolVersion: 1 });
      const { sessionId } = await run.whileRunning(
        editor.agent.request('session/new', { cwd: repo, mcpServers: [] }),
      );
      const turn = await run.whileRunning(
        editor.agent.request('session/prompt', {
          sessionId,
          prompt: [{ type: 'text', text: PROMPT }],
        }),
      );
      expect(turn).toEqual({ stopReason: 'end_turn' });
    } finally {
      child.stdin.end();
    }
    const { status, stderr } = await run.ended;
    expect(status, stderr).toBe(0);
    expect(stderr).not.toMatch(/passphrase/iu);
    const sealed = records();
    expect(sealed.length).toBeGreaterThan(0);
    for (const record of sealed) expectSealed(record);
  });
});

// The product refuses secure conversations on Windows, so no surface starts in them there.
describe.runIf(process.platform !== 'win32')(
  'mcp serve over stdio in secure conversations, from source',
  () => {
    it('completes the handshake, lists its tools and seals its session', async () => {
      clearRecords();
      const run = spawnSourceRun(launcher, ['mcp', 'serve', ...COMMON], {
        cwd: repo,
        env: createBuiltInBinaryEnvironment(home),
      });
      // The SDK's line transport over any two streams. Its client transport would start the process
      // itself and kill it two seconds after closing its stdin.
      const transport = new StdioServerTransport(run.child.stdout, run.child.stdin);
      const mcp = new Client({ name: 'secure-source-run', version: '1' });
      try {
        await run.whileRunning(mcp.connect(transport, NO_REQUEST_DEADLINE));
        const listed = await run.whileRunning(mcp.listTools(undefined, NO_REQUEST_DEADLINE));
        expect(listed.tools.map((tool) => tool.name)).toContain('robota_submit');
      } finally {
        run.child.stdin.end();
      }
      const { status, stderr } = await run.ended;
      await mcp.close();
      expect(status, stderr).toBe(0);
      expect(stderr).not.toMatch(/passphrase/iu);
      const sealed = records();
      expect(sealed.length).toBeGreaterThan(0);
      for (const record of sealed) expectSealed(record);
    });
  },
);
