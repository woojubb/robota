/**
 * The terminal in secure conversations, run from source on a pseudo-terminal as a person would
 * start it, in a state root where the keyring file and the conversation mode choice are on disk.
 * It starts without asking for a passphrase, answers a prompt and seals what it writes, asks for the
 * passphrase only when `/unlock` is typed and keeps what is typed out of its screen, keeps the Node
 * inspector closed against a same-user SIGUSR1 while the keys are open, by holding the signal, and
 * closes the keys again on `/lock`. A process whose inspector is open anyway is never asked for a
 * passphrase: one opened by a signal that landed before the entry held it, and one opened by the
 * launch itself. Neither depends on timing: the first holds the entry back until the signal has
 * opened the inspector, the second opens it at launch. The replay provider answers from a recorded
 * log, so no model or key is involved. A bare Node process with the same launch options is the
 * control: the same signal opens its inspector.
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
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { FIXTURE_PASSPHRASE } from '@robota-sdk/agent-local-host/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createBuiltInBinaryEnvironment,
  createBuiltInBinaryRuntime,
} from './helpers/product-runtime.js';
import { enableSecureConversations } from './helpers/secure-product-state.js';
import { TestTerminal } from './helpers/terminal.js';
import { startTestRuntimeBroker } from './helpers/test-workspace-root-broker.js';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const launcher = path.join(repoRoot, 'scripts', 'dev', 'agent');
const replayLog = fileURLToPath(new URL('./e2e/fixtures/cross-fidelity.jsonl', import.meta.url));
const ANSWER = 'CROSS_FIDELITY_OK';
const PROMPT = 'PROMPT-CANARY-secure-terminal-run-9f3a';
const BANNER = /Debugger listening on ws:\/\//u;

let scratch: string;
let home: string;
let repo: string;
let state: string;
let sessions: string;
let releaseEntry: string;
let parkBeforeEntry: string;
let reportHeldSignal: string;
/**
 * Preloaded before the entry, it says when a SIGUSR1 reaches the process's own listener. It adds its
 * listener only once the process has one: added first, it would itself hold the signal.
 */
const REPORT_HELD_SIGNAL = `process.on('newListener', function watch(name) {
  if (name !== 'SIGUSR1') return;
  process.off('newListener', watch);
  queueMicrotask(() => process.on('SIGUSR1', () => {
    // Its own listener holds the signal too, so another one has to be there still.
    process.stdout.write(process.listenerCount('SIGUSR1') > 1 ? 'SIGUSR1-HELD\\n' : 'SIGUSR1-LOST\\n');
  }));
});
`;
/**
 * Preloaded before the entry, it parks the process, with its event loop running, until the test
 * releases it. Node has installed its signal handling by then and the entry has not run, so nothing
 * holds SIGUSR1: the state of a process in the first moments of its start, kept for as long as the
 * test needs a signal to land in it. It looks for the release file again and again, with no bound of
 * its own: reading the terminal would consume what is typed, and the test ends a process still parked.
 */
const parkUntilReleased = (path: string) => `import { existsSync } from 'node:fs';
process.stdout.write('PARKED-BEFORE-ENTRY\\n');
while (!existsSync(${JSON.stringify(path)})) await new Promise((resolve) => setTimeout(resolve, 5));
`;

let broker: Awaited<ReturnType<typeof startTestRuntimeBroker>> | undefined;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'robota-secure-tty-')));
  home = path.join(scratch, 'home');
  repo = path.join(scratch, 'repo');
  state = path.join(home, '.robota');
  sessions = path.join(state, 'secure-v1', 'sessions');
  releaseEntry = path.join(scratch, 'release-entry');
  parkBeforeEntry = path.join(scratch, 'park-before-entry.mjs');
  reportHeldSignal = path.join(scratch, 'report-held-signal.mjs');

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
  // Neither the welcome nor the web search question is what this run is about.
  writeFileSync(path.join(state, 'onboarded'), '1\n');
  execFileSync('git', ['init', '--quiet', repo], { env: { ...process.env, HOME: home } });
  // The commands ask the workspace broker of this state: this one, in place of a start that has a limit.
  broker = await startTestRuntimeBroker(createBuiltInBinaryRuntime(home));
  await enableSecureConversations(createBuiltInBinaryRuntime(home));
  writeFileSync(parkBeforeEntry, parkUntilReleased(releaseEntry));
  writeFileSync(reportHeldSignal, REPORT_HELD_SIGNAL);
});

afterAll(async () => {
  await broker?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** Every session record sealed in the user's store, with its bytes. */
function records(): Buffer[] {
  if (!existsSync(sessions)) return [];
  return readdirSync(sessions)
    .filter((name) => /^session_.*\.json$/u.test(name))
    .map((name) => readFileSync(path.join(sessions, name)));
}

/** A random inspector port, so a process that does open one never collides with another program's. */
const INSPECTOR_PORT_OPTION = '--inspect-port=0';
/** Opens the inspector as the process starts, on a random port, so the launch itself has one open. */
const INSPECTOR_AT_LAUNCH_OPTION = '--inspect=0';
const PARKED = /PARKED-BEFORE-ENTRY/u;
const LAUNCH_ARGUMENTS = [
  '--session-log',
  replayLog,
  '--restricted-workspace',
  '--disable-update-check',
];
const BARE_READY = /BARE-READY/u;

// Secure conversations are unavailable on Windows, and `scripts/dev/agent` is a POSIX shell script.
describe.skipIf(process.platform === 'win32')(
  'the terminal in secure conversations, from source',
  () => {
    it('starts without a passphrase, answers, unlocks on /unlock, keeps its inspector closed and locks on /lock', async () => {
      rmSync(path.join(state, 'secure-v1'), { recursive: true, force: true });
      const terminal = new TestTerminal(
        launcher,
        LAUNCH_ARGUMENTS,
        {
          ...createBuiltInBinaryEnvironment(home),
          NODE_OPTIONS: `${INSPECTOR_PORT_OPTION} --import=${pathToFileURL(reportHeldSignal).href}`,
          TERM: 'xterm-256color',
          NO_COLOR: '1',
        },
        repo,
      );
      try {
        await terminal.waitFor(/Type a message or \/help/u);
        expect(terminal.all()).not.toMatch(/passphrase/iu);

        await terminal.type(PROMPT);
        await terminal.waitFor(new RegExp(ANSWER, 'u'));
        await waitForRecord(terminal);
        const sealed = records();
        expect(sealed).toHaveLength(1);
        expect(sealed[0]!.subarray(0, 4).toString('latin1')).toBe('RSL1');
        expect(sealed[0]!.includes(Buffer.from(PROMPT))).toBe(false);
        expect(sealed[0]!.includes(Buffer.from(ANSWER))).toBe(false);

        await terminal.type('/unlock');
        await terminal.waitFor(/Passphrase: /u);
        // The secret prompt reads one character at a time, so Enter can arrive with the text.
        terminal.pty.write(`${FIXTURE_PASSPHRASE}\r`);
        await terminal.waitFor(/Unlocked: sealed sessions can be read/u);

        // A program of the same user signals the process that now holds the keys.
        process.kill(terminal.pid, 'SIGUSR1');
        // The signal reaches the product's own listener, or it opens the inspector.
        const reached = await terminal.waitFor(
          /SIGUSR1-HELD|SIGUSR1-LOST|Debugger listening on ws:/u,
        );
        expect(reached).toMatch(/SIGUSR1-HELD/u);
        expect(() => process.kill(terminal.pid, 0)).not.toThrow();

        await terminal.type('/lock');
        await terminal.waitFor(/Locked: new conversations are still sealed/u);
        await terminal.type('/exit');
        await terminal.waitFor(/Exit the session\?/u);
        terminal.pty.write('\r');
        await terminal.exit();
        expect(terminal.exited?.exitCode).toBe(0);
        // Over everything the process showed, to its end.
        expect(terminal.all()).not.toMatch(BANNER);
        // What was typed at the secret prompt is shown nowhere.
        expect(terminal.all()).not.toContain(FIXTURE_PASSPHRASE);
      } finally {
        terminal.pty.kill();
      }
    });

    it('asks for no passphrase when a same-user signal landed before the entry held it', async () => {
      rmSync(releaseEntry, { force: true });
      const terminal = new TestTerminal(
        launcher,
        LAUNCH_ARGUMENTS,
        {
          ...createBuiltInBinaryEnvironment(home),
          NODE_OPTIONS: `${INSPECTOR_PORT_OPTION} --import=${pathToFileURL(parkBeforeEntry).href}`,
          TERM: 'xterm-256color',
          NO_COLOR: '1',
        },
        repo,
      );
      try {
        // The entry has not run, so nothing holds the signal: the inspector it opens survives the
        // entry's own hardening, which comes after, and stays open for the life of the process.
        await terminal.waitFor(PARKED);
        process.kill(terminal.pid, 'SIGUSR1');
        await terminal.waitFor(BANNER);
        writeFileSync(releaseEntry, '');
        await expectNoPassphraseAskedThenExit(terminal);
      } finally {
        terminal.pty.kill();
      }
    });

    it('asks for no passphrase when the launch itself opened the inspector', async () => {
      const terminal = new TestTerminal(
        launcher,
        LAUNCH_ARGUMENTS,
        {
          ...createBuiltInBinaryEnvironment(home),
          NODE_OPTIONS: INSPECTOR_AT_LAUNCH_OPTION,
          TERM: 'xterm-256color',
          NO_COLOR: '1',
        },
        repo,
      );
      try {
        await terminal.waitFor(BANNER);
        await expectNoPassphraseAskedThenExit(terminal);
      } finally {
        terminal.pty.kill();
      }
    });

    it('is the control that can fail: a bare Node process with the same options opens its inspector on that signal', async () => {
      const bare = new TestTerminal(
        process.execPath,
        ['-e', "process.stdout.write('BARE-READY\\n'); setInterval(() => {}, 1000)"],
        { ...createBuiltInBinaryEnvironment(home), NODE_OPTIONS: INSPECTOR_PORT_OPTION },
        repo,
      );
      try {
        await bare.waitFor(BARE_READY);
        process.kill(bare.pid, 'SIGUSR1');
        await bare.waitFor(BANNER);
      } finally {
        bare.pty.kill();
      }
    });
  },
);

/** Asks for the unlock in a process with an inspector open, and finds the refusal and no prompt. */
async function expectNoPassphraseAskedThenExit(terminal: TestTerminal): Promise<void> {
  await terminal.waitFor(/Type a message or \/help/u);
  await terminal.type('/unlock');
  await terminal.waitFor(/debugger inspector open/u);

  await terminal.type('/exit');
  await terminal.waitFor(/Exit the session\?/u);
  terminal.pty.write('\r');
  await terminal.exit();
  expect(terminal.exited?.exitCode).toBe(0);
  // No prompt was opened, to the end of the process, so nothing typed could have been read by it.
  expect(terminal.all()).not.toMatch(/Passphrase: /u);
}

/** The record is written when the turn completes, which can follow the answer by a moment. */
async function waitForRecord(terminal: TestTerminal): Promise<void> {
  // Nothing announces the write. The file stays once written, so looking again cannot miss it.
  while (records().length === 0 && terminal.exited === undefined) await delay(50);
}
