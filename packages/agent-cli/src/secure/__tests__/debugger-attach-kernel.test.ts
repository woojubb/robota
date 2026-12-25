/**
 * The kernel's side of refusing debugger attach, which no fake can prove: a real process that
 * applies the policy the way the product's secure key-holding processes do refuses `lldb -p <pid>`,
 * and the controls — a process that never applied it, and one started under the developer opt-out —
 * are attached. Runs on macOS where `lldb` can attach to a process of this user at all: installed,
 * and this session permitted to debug. Elsewhere the suite's name says why it does not run.
 */

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../..', import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'debugger-attach-')));
const sourceUrl = (path: string): string => JSON.stringify(pathToFileURL(join(root, path)).href);

/** What a key-holding secure process does at start: apply the policy with its environment. */
const entry = join(scratch, 'entry.mjs');
writeFileSync(
  entry,
  `import { denyDebuggerAttachForReadKeys } from ${sourceUrl('packages/agent-cli/src/secure/debugger-attach.ts')};
const mode = process.argv[2];
const state = mode === 'control' ? 'control' : denyDebuggerAttachForReadKeys({ environment: process.env });
process.stdout.write('ready ' + state + '\\n');
process.stdin.resume();
`,
);

const children: ChildProcessWithoutNullStreams[] = [];
afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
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
    child.on('exit', (code) =>
      reject(new Error(`entry exited with ${code} before ready: ${errors}`)),
    );
  });
}

interface IAttach {
  readonly attached: boolean;
  readonly output: string;
  /** lldb did not end in time, so nothing was judged. */
  readonly timedOut: boolean;
}

/** Attaches to `pid` with lldb and detaches again; a refused attach prints why and never detaches. */
function attach(pid: number): IAttach {
  const result = spawnSync(
    'xcrun',
    ['lldb', '-p', String(pid), '--batch', '-o', 'process detach'],
    { encoding: 'utf8', timeout: 60_000 },
  );
  const output = `${result.stdout}${result.stderr}`;
  if (process.env['DEBUGGER_ATTACH_TEST_VERBOSE'] !== undefined) {
    process.stderr.write(`--- lldb -p ${pid}\n${output}\n`);
  }
  const timedOut = (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
  return { attached: /Process \d+ detached/u.test(output), output, timedOut };
}

/**
 * Why attaching cannot be judged here, or `undefined` when it can: asked of the kernel by attaching
 * once to a throwaway process that runs none of the product's code.
 */
async function cannotRunBecause(): Promise<string | undefined> {
  if (process.platform !== 'darwin') return 'not macOS';
  if (spawnSync('xcrun', ['--find', 'lldb']).status !== 0) return 'lldb is not installed';
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  children.push(child);
  // Ended here: no hook runs for a file whose every case is skipped.
  try {
    await once(child, 'spawn');
    const outcome = child.pid === undefined ? undefined : attach(child.pid);
    if (outcome?.timedOut) return 'lldb did not finish attaching in time in this session';
    if (!outcome?.attached) return 'lldb may not attach to a process of this user in this session';
    return undefined;
  } finally {
    child.kill('SIGKILL');
  }
}

const skipReason = await cannotRunBecause();
const suite =
  skipReason === undefined
    ? 'PT_DENY_ATTACH on a real process (macOS, lldb)'
    : `PT_DENY_ATTACH on a real process (macOS, lldb) (cannot run here: ${skipReason})`;

describe.skipIf(skipReason !== undefined)(suite, () => {
  it('lets lldb attach to a process that never applied the policy (control)', async () => {
    const { pid } = await startEntry('control');

    const outcome = attach(pid);

    expect(outcome.output).toContain(`Process ${pid} stopped`);
    expect(outcome.attached).toBe(true);
  }, 90_000);

  it('refuses lldb attach once the key-holding process applied the policy', async () => {
    const { pid, state } = await startEntry('apply');
    expect(state).toBe('denied');

    const outcome = attach(pid);

    expect(outcome.attached).toBe(false);
    expect(outcome.output).not.toContain(`Process ${pid} stopped`);
    expect(outcome.output).toMatch(/attach failed|unable to attach|not permitted/iu);
    // The refused attach must not have cost the process its life.
    expect(() => process.kill(pid, 0)).not.toThrow();
  }, 90_000);

  it('lets lldb attach under the developer opt-out, which then refuses read keys', async () => {
    const { pid, state } = await startEntry('apply', { PRODUCT_ALLOW_DEBUGGER_ATTACH: '1' });
    expect(state).toBe('opted-out');

    const outcome = attach(pid);

    expect(outcome.attached).toBe(true);
  }, 90_000);
});
