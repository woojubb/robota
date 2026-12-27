/**
 * The kernel's side of refusing debugger attach, which no fake can prove: a real process that
 * applies the policy the way the product's secure key-holding processes do refuses `lldb -p <pid>`,
 * and the controls — a process that never applied it, and one started under the developer opt-out —
 * are attached. Runs on macOS where `lldb` can attach to a process of this user at all: installed,
 * developer mode on, and this session permitted to debug. Elsewhere the suite's name, or for a refusal
 * of the kernel's each case, says why it does not run. Nothing here is a matter of time: an `lldb`
 * that does not end hangs its test.
 */

import {
  spawn,
  spawnSync,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../..', import.meta.url));
let scratch: string;
let entry: string;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'debugger-attach-')));
  const sourceUrl = (path: string): string => JSON.stringify(pathToFileURL(join(root, path)).href);

  /** What a key-holding secure process does at start: apply the policy with its environment. */
  entry = join(scratch, 'entry.mjs');
  writeFileSync(
    entry,
    `import { denyDebuggerAttachForReadKeys } from ${sourceUrl('packages/agent-cli/src/secure/debugger-attach.ts')};
const mode = process.argv[2];
const state = mode === 'control' ? 'control' : denyDebuggerAttachForReadKeys({ environment: process.env });
process.stdout.write('ready ' + state + '\\n');
process.stdin.resume();
`,
  );
});

const children: ChildProcessWithoutNullStreams[] = [];
/** Every lldb still at work: one that hangs its test is ended with the file. */
const running = new Set<ChildProcess>();
afterAll(() => {
  for (const child of [...children, ...running]) child.kill('SIGKILL');
  rmSync(scratch, { recursive: true, force: true });
});

interface IStarted {
  readonly pid: number;
  readonly state: string;
}

function startEntry(mode: 'apply' | 'control', env: NodeJS.ProcessEnv = {}): Promise<IStarted> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--import',
        join(root, 'node_modules/tsx/dist/loader.mjs'),
        '--conditions=product-source',
        entry,
        mode,
      ],
      { env: { ...process.env, PRODUCT_ALLOW_DEBUGGER_ATTACH: '', ...env } },
    );
    children.push(child);
    let output = '';
    let errors = '';
    child.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString('utf8');
    });
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
      const ready = /^ready (\S+)$/mu.exec(output);
      if (ready !== null && child.pid !== undefined)
        resolve({ pid: child.pid, state: ready[1] ?? '' });
    });
    child.on('error', reject);
    child.on('close', (code) =>
      reject(new Error(`entry exited with ${code} before ready: ${errors}`)),
    );
  });
}

interface IAttach {
  readonly attached: boolean;
  /** The tools say that they may not attach. */
  readonly denied: boolean;
  /**
   * The attach failed, and not for want of time. The kernel's denial of one process can end the debug
   * server, and then shows only as a lost connection.
   */
  readonly refused: boolean;
  readonly output: string;
}

/** lldb gives its debug server six seconds for an answer unless it is told otherwise; a day is no limit here. */
const NO_ANSWER_LIMIT = 'settings set plugin.process.gdb-remote.packet-timeout 86400';

/** Attaches to `pid` with lldb and detaches again; a refused attach prints why and never detaches. */
async function attach(pid: number): Promise<IAttach> {
  const lldb = spawn(
    'xcrun',
    ['lldb', '-O', NO_ANSWER_LIMIT, '-p', String(pid), '--batch', '-o', 'process detach'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  running.add(lldb);
  let output = '';
  // Only what went wrong: the commands given to lldb are repeated on its stdout.
  let errors = '';
  lldb.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk;
  });
  lldb.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk;
    errors += chunk;
  });
  await once(lldb, 'close');
  running.delete(lldb);
  if (process.env['DEBUGGER_ATTACH_TEST_VERBOSE'] !== undefined) {
    process.stderr.write(`--- lldb -p ${pid}\n${output}\n`);
  }
  return {
    attached: /Process \d+ detached/u.test(output),
    denied: /not allowed to attach|non-interactive debug session|not permitted/iu.test(errors),
    // lldb begins every failed attach alike. Its debug server gives the process half a minute to stop,
    // and names no timeout when it did not.
    refused:
      /attach failed|unable to attach|not permitted/iu.test(errors) &&
      !/time(?:d )?out|could not pause execution/iu.test(errors),
    output,
  };
}

/** What this machine lacks for an attach by lldb, or `undefined` when it has everything. */
function cannotRunBecause(): string | undefined {
  if (process.platform !== 'darwin') return 'not macOS';
  if (spawnSync('xcrun', ['--find', 'lldb']).status !== 0) return 'lldb is not installed';
  const { stdout } = spawnSync('DevToolsSecurity', ['-status'], { encoding: 'utf8' });
  if (/disabled/u.test(stdout ?? ''))
    return 'developer mode is off, so macOS asks a person before lldb may attach';
  return undefined;
}

const skipReason = cannotRunBecause();
const suite =
  skipReason === undefined
    ? 'PT_DENY_ATTACH on a real process (macOS, lldb)'
    : `PT_DENY_ATTACH on a real process (macOS, lldb) (cannot run here: ${skipReason})`;

describe.skipIf(skipReason !== undefined)(suite, () => {
  let refusal: string | undefined;

  // The kernel is asked by attaching once to a process that runs none of the product's code.
  beforeAll(async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    children.push(child);
    await once(child, 'spawn');
    const { attached, denied, output } = await attach(child.pid!);
    if (attached) return;
    if (!denied) throw new Error(`lldb neither attached nor said that it may not: ${output}`);
    refusal = 'lldb may not attach to a process of this user in this session';
  });

  beforeEach(({ skip }) => {
    if (refusal !== undefined) skip(refusal);
  });

  it('lets lldb attach to a process that never applied the policy (control)', async () => {
    const { pid } = await startEntry('control');

    const outcome = await attach(pid);

    expect(outcome.output).toContain(`Process ${pid} stopped`);
    expect(outcome.attached).toBe(true);
  });

  it('refuses lldb attach once the key-holding process applied the policy', async () => {
    const { pid, state } = await startEntry('apply');
    expect(state).toBe('denied');

    const outcome = await attach(pid);

    expect(outcome.attached).toBe(false);
    expect(outcome.output).not.toContain(`Process ${pid} stopped`);
    expect(outcome.refused, outcome.output).toBe(true);
    // The refused attach must not have cost the process its life.
    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it('lets lldb attach under the developer opt-out, which then refuses read keys', async () => {
    const { pid, state } = await startEntry('apply', { PRODUCT_ALLOW_DEBUGGER_ATTACH: '1' });
    expect(state).toBe('opted-out');

    const outcome = await attach(pid);

    expect(outcome.attached).toBe(true);
  });
});
