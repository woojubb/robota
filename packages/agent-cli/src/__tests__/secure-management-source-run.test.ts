/**
 * Help, version, the session listing and saving a provider profile, run from source as a person would
 * start them, in a state root where secure conversations are on and a sealed session is saved. None
 * of them is a conversation surface, so each runs with no key holder and builds no store: they print
 * and exit 0 without asking for a passphrase, and the sealed record is neither listed nor touched.
 * `usage`, `usage export` and `session analyze` are the counter-case: everything they report is in
 * the sealed records, so they say so and exit 1 before anything is read.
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
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  createBuiltInBinaryEnvironment,
  createBuiltInBinaryRuntime,
} from './helpers/product-runtime.js';
import { enableSecureConversations } from './helpers/secure-product-state.js';
import { endSourceRuns, runSource } from './helpers/source-run.js';
import { startTestRuntimeBroker } from './helpers/test-workspace-root-broker.js';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const launcher = path.join(repoRoot, 'scripts', 'dev', 'agent');
const replayLog = fileURLToPath(new URL('./e2e/fixtures/cross-fidelity.jsonl', import.meta.url));
const PROMPT = 'PROMPT-CANARY-secure-management-run-7c1e';
const REFUSAL =
  'Secure conversation sealing key holder is unavailable; no conversation store may open.';
const sealed = (command: string): string =>
  `\`robota ${command}\` reads saved conversations, which are sealed in secure mode; open them in the terminal after /unlock.\n`;

let scratch: string;
let home: string;
let repo: string;
let state: string;
let sessions: string;

let broker: Awaited<ReturnType<typeof startTestRuntimeBroker>> | undefined;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'robota-secure-mgmt-')));
  home = path.join(scratch, 'home');
  repo = path.join(scratch, 'repo');
  state = path.join(home, '.robota');
  sessions = path.join(state, 'secure-v1', 'sessions');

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
  // The commands ask the workspace broker of this state: this one, in place of a start that has a limit.
  broker = await startTestRuntimeBroker(createBuiltInBinaryRuntime(home));
  await enableSecureConversations(createBuiltInBinaryRuntime(home));
  // One saved session, sealed by print mode, which the commands below must leave alone.
  const seed = await runSource(
    launcher,
    ['-p', PROMPT, '--session-log', replayLog, '--restricted-workspace', '--disable-update-check'],
    { cwd: repo, env: createBuiltInBinaryEnvironment(home) },
  );
  if (seed.status !== 0) throw new Error(`seeding the sealed session failed: ${seed.stderr}`);
});

afterEach(endSourceRuns);
afterAll(async () => {
  await endSourceRuns();
  await broker?.close();
  rmSync(scratch, { recursive: true, force: true });
});

function run(args: readonly string[]) {
  return runSource(launcher, args, { cwd: repo, env: createBuiltInBinaryEnvironment(home) });
}

/** The sealed records and their bytes. */
function records(): Map<string, Buffer> {
  if (!existsSync(sessions)) return new Map();
  return new Map(
    readdirSync(sessions)
      .filter((name) => /^session_.*\.json$/u.test(name))
      .map((name) => [name, readFileSync(path.join(sessions, name))] as const),
  );
}

// Windows refuses these commands in a secure state root, which `secure-management-commands.test.ts` shows there.
describe.runIf(process.platform !== 'win32')(
  'commands that read no conversation, from source, in secure conversations',
  () => {
    it('has a sealed session saved to leave alone', () => {
      const saved = records();
      expect(saved.size).toBe(1);
      for (const bytes of saved.values())
        expect(bytes.subarray(0, 4).toString('latin1')).toBe('RSL1');
    });

    it('prints its version and exits 0', async () => {
      const result = await run(['--version']);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/^robota \S+\n$/u);
      expect(result.stderr).toBe('');
    });

    it.each([['--help'], ['-h']])('prints its help for %s and exits 0', async (flag) => {
      const result = await run([flag]);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('Usage: robota [options]');
      expect(result.stderr).toBe('');
    });

    it('lists no saved session, says they are sealed, and never asks for a passphrase', async () => {
      const before = records();
      const result = await run(['session', 'list']);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('Live processes (not linked to saved sessions):');
      expect(result.stdout).toContain(
        'Saved sessions are sealed in secure mode and are not listed here',
      );
      expect(result.stdout).toContain('Supervised sessions');
      for (const name of before.keys()) {
        expect(result.stdout).not.toContain(name.replace(/\.json$/u, ''));
      }
      expect(`${result.stdout}${result.stderr}`).not.toMatch(/passphrase/iu);
      expect(result.stderr).toBe('');
      expect(records()).toEqual(before);
    });

    it('marks the saved sessions of the JSON listing as sealed', async () => {
      const result = await run(['session', 'list', '--format', 'json']);

      expect(result.status, result.stderr).toBe(0);
      const listing = JSON.parse(result.stdout) as Record<string, unknown>;
      expect(listing['saved']).toEqual([]);
      expect(listing['savedSealed']).toBe(true);
      expect(listing['live']).toEqual({ status: 'available', processes: [] });
      expect(listing['supervised']).toEqual({ status: 'available', sessions: [] });
    });
  },
);

// Windows refuses these commands in a secure state root, which `secure-management-commands.test.ts` shows there.
describe.runIf(process.platform !== 'win32')(
  'commands that read saved conversations, from source, in secure conversations',
  () => {
    it.each([
      ['usage', ['usage'], 'usage'],
      ['usage --format json', ['usage', '--format', 'json'], 'usage'],
      ['usage export', ['usage', 'export', '--endpoint', 'http://127.0.0.1:9'], 'usage export'],
      ['session analyze', ['session', 'analyze'], 'session analyze'],
      ['session analyze --usage', ['session', 'analyze', '--usage'], 'session analyze'],
    ])(
      'says %s reads sealed conversations, and leaves the sealed record alone',
      async (_name, args, command) => {
        const before = records();
        const result = await run(args);

        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe(sealed(command));
        expect(result.stderr).not.toContain(REFUSAL);
        expect(`${result.stdout}${result.stderr}`).not.toMatch(/passphrase/iu);
        expect(records()).toEqual(before);
      },
    );

    it('keeps the help of `usage`', async () => {
      const result = await run(['usage', '--help']);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('Usage: robota usage [options]');
      expect(result.stderr).toBe('');
    });
  },
);

// Windows refuses these commands in a secure state root, which `secure-management-commands.test.ts` shows there.
describe.runIf(process.platform !== 'win32')(
  'saving a provider profile, from source, in secure conversations',
  () => {
    it('saves it with no key holder, no passphrase and no store, leaving the sealed record alone', async () => {
      const before = records();
      const result = await runSource(
        launcher,
        [
          '--configure-provider',
          'work',
          '--type',
          'openai',
          '--model',
          'gpt-test',
          '--api-key-env',
          'SECURE_SETUP_RUN_KEY',
        ],
        {
          cwd: repo,
          env: { ...createBuiltInBinaryEnvironment(home), SECURE_SETUP_RUN_KEY: 'synthetic' },
        },
      );

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe(
        `Provider profile saved to ${path.join(state, 'settings.json')}\n`,
      );
      expect(result.stderr).toBe('');
      expect(`${result.stdout}${result.stderr}`).not.toMatch(/passphrase/iu);
      const settings = JSON.parse(readFileSync(path.join(state, 'settings.json'), 'utf8')) as {
        providers: Record<string, { model?: string }>;
      };
      expect(settings.providers['work']?.model).toBe('gpt-test');
      expect(settings.providers['anthropic']).toBeDefined();
      expect(records()).toEqual(before);
    });
  },
);
