/**
 * The kernel's side of refusing debugger attach, which no fake can prove: a real process that
 * applies the policy the way the product's secure key-holding processes do refuses `lldb -p <pid>`,
 * and the controls — a process that never applied it, and one started under the developer opt-out —
 * are attached. Runs on macOS with `lldb` installed only.
 */

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../..', import.meta.url));
const lldb = process.platform === 'darwin' ? spawnSync('xcrun', ['--find', 'lldb']) : undefined;
const runnable = lldb?.status === 0;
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
  return { attached: /Process \d+ detached/u.test(output), output };
}

describe.skipIf(!runnable)('PT_DENY_ATTACH on a real process (macOS, lldb)', () => {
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
