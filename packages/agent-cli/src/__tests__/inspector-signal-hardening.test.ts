/**
 * Node opens its inspector when a process receives SIGUSR1, and any program of the same user can send
 * that signal and then read the environment or drive the process through the debugger. Making the
 * process undumpable does not stop this: the inspector runs inside the process. Each case starts a
 * real process the way the product starts it, asserts what holds the signal, sends it, and asserts
 * that no inspector opened.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { SUBAGENT_WORKER_MODE_FLAG } from '@robota-sdk/agent-subagent-runner';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { resolveSelfForkWorkerEntry } from '../subagents/self-fork-worker-entry.js';
import {
  INSPECTOR_REPORT,
  signalOnceReady,
  type ISignalOutcome,
} from './helpers/inspector-signal.js';

const root = fileURLToPath(new URL('../../../..', import.meta.url));
let scratch: string;
let wrapper: string;
let workerEntry: string;
let hardenedEntry: string;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'inspector-signal-')));
  /** The shipped CommonJS wrapper beside a stand-in for the module graph it imports. */
  wrapper = join(scratch, 'wrapper', 'bin', 'agent.cjs');
  mkdirSync(join(scratch, 'wrapper', 'bin'), { recursive: true });
  mkdirSync(join(scratch, 'wrapper', 'dist', 'node'), { recursive: true });
  writeFileSync(join(scratch, 'wrapper', 'package.json'), '{"type":"module"}\n');
  copyFileSync(join(root, 'packages/agent-cli/bin/agent.cjs'), wrapper);
  writeFileSync(join(scratch, 'wrapper', 'dist', 'node', 'bin.js'), INSPECTOR_REPORT);

  /** A worker entry that protects nothing itself: whatever keeps the inspector closed came from its spawn. */
  workerEntry = join(scratch, 'worker-entry.mjs');
  writeFileSync(
    workerEntry,
    `if (!process.argv.includes(${JSON.stringify(SUBAGENT_WORKER_MODE_FLAG)})) process.exit(2);\n${INSPECTOR_REPORT}`,
  );

  /** What the product's own entries apply to their process, imported from source. */
  hardenedEntry = join(scratch, 'hardened-entry.mjs');
  writeFileSync(
    hardenedEntry,
    `import { hardenProductProcess } from ${JSON.stringify(pathToFileURL(join(root, 'packages/agent-cli/src/process-hardening.ts')).href)};
hardenProductProcess();
${INSPECTOR_REPORT}`,
  );
});

afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
  rmSync(scratch, { recursive: true, force: true });
});

const children: ChildProcessWithoutNullStreams[] = [];

/** Starts `argv` with an inspector port of the system's choosing, should one open, and signals it. */
function startAndSignal(argv: readonly string[]): Promise<ISignalOutcome> {
  const child = spawn(process.execPath, [...argv], {
    env: { ...process.env, NODE_OPTIONS: '--inspect-port=0' },
  });
  children.push(child);
  return signalOnceReady(child);
}

const TSX_LOADER = [
  '--import',
  join(root, 'node_modules/tsx/dist/loader.mjs'),
  '--conditions=product-source',
];

const noSignal = process.platform === 'win32';
const suite = noSignal
  ? 'SIGUSR1 inspector hardening (cannot run here: Windows has no SIGUSR1)'
  : 'SIGUSR1 inspector hardening';
const noFlag = !process.allowedNodeEnvironmentFlags.has('--disable-sigusr1');
const CLOSED = { inspectorUrl: 'none', announced: false } as const;

describe.skipIf(noSignal)(suite, () => {
  it('keeps the inspector closed in the executable wrapper, before its module graph loads', async () => {
    const outcome = await startAndSignal([wrapper]);

    expect(outcome).toEqual({ heldBy: 'listener', ...CLOSED });
  });

  it('keeps the inspector closed in a process the product entry hardened', async () => {
    const outcome = await startAndSignal([...TSX_LOADER, hardenedEntry]);

    expect(outcome).toEqual({ heldBy: 'listener', ...CLOSED });
  });

  it.skipIf(noFlag)(
    noFlag
      ? 'starts a self-fork worker with the inspector signal disabled (cannot run here: this Node has no --disable-sigusr1)'
      : 'starts a self-fork worker with the inspector signal disabled from its first instruction',
    async () => {
      const originalArgv = [...process.argv];
      let entry: ReturnType<typeof resolveSelfForkWorkerEntry>;
      try {
        process.argv.splice(1, process.argv.length - 1, workerEntry);
        entry = resolveSelfForkWorkerEntry();
      } finally {
        process.argv.splice(0, process.argv.length, ...originalArgv);
      }

      // The argv the subagent runner builds from the entry the product hands it.
      const outcome = await startAndSignal([
        ...(entry.execArgv ?? []),
        ...entry.args,
        SUBAGENT_WORKER_MODE_FLAG,
      ]);

      expect(outcome).toEqual({ heldBy: 'disabled', ...CLOSED });
    },
  );
});
