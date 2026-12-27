/**
 * The kernel's side of same-user inspection hardening, which no fake can prove: a second process of
 * the same user is refused `/proc/<pid>/environ` of a hardened process and still gets it from an
 * unhardened one, the hardened process still does the product's own work through `/proc/self`, and
 * SIGUSR1 opens no inspector a same-user client could connect to. Runs on a Linux kernel, without
 * `CAP_SYS_PTRACE`: a process holding it reads every environment whatever its dumpable state, so
 * the comparison would say nothing.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INSPECTOR_REPORT, signalOnceReady } from './helpers/inspector-signal.js';
import { resolveSdk } from './helpers/sdk-url.js';

const root = fileURLToPath(new URL('../../../..', import.meta.url));
/** Why the kernel here cannot show the refusal, or `undefined` when it can. */
function cannotRunBecause(): string | undefined {
  if (process.platform !== 'linux') return 'not a Linux kernel';
  const status = readFileSync('/proc/self/status', 'utf8');
  const effective = BigInt(`0x${/^CapEff:\s*([0-9a-f]+)$/mu.exec(status)?.[1] ?? '0'}`);
  const CAP_SYS_PTRACE = BigInt(19);
  if (((effective >> CAP_SYS_PTRACE) & BigInt(1)) === BigInt(1))
    return 'this process holds CAP_SYS_PTRACE';
  return undefined;
}
const skipReason = cannotRunBecause();
let scratch: string;
let entry: string;
let battery: string;
let wrapper: string;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'process-hardening-')));
  const READY = `process.stdout.write('ready ' + applied + '\\n');\nprocess.stdin.resume();\n`;
  const sourceUrl = (path: string): string => JSON.stringify(pathToFileURL(join(root, path)).href);
  const sdkUrl = (name: string): string => JSON.stringify(resolveSdk(name));

  entry = join(scratch, 'entry.mjs');
  writeFileSync(
    entry,
    `import { hardenProcessAgainstSameUserInspection, hardenProductProcess } from ${sourceUrl('packages/agent-cli/src/process-hardening.ts')};
const mode = process.argv[2];
const applied = mode === 'harden' ? hardenProcessAgainstSameUserInspection() : mode === 'product' ? (hardenProductProcess(), 'product') : false;
${INSPECTOR_REPORT}${READY}`,
  );

  /**
   * A hardened process doing what the product does through `/proc/self`: a trusted project-state
   * write walks `/proc/self/fd`, a directory removal also reads each directory's mount id from
   * `/proc/self/fdinfo`, and the Read tool's path guard resolves `/proc/self/fd/<n>`. The escaping
   * link and the linked ancestor are the negative controls: still refused once hardened.
   */
  battery = join(scratch, 'battery.mjs');
  writeFileSync(
    battery,
    `import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hardenProductProcess } from ${sourceUrl('packages/agent-cli/src/process-hardening.ts')};
import { getWorkspaceProjectStateStorage } from ${sdkUrl('@robota-sdk/agent-framework')};
import { createNodeWorkspaceTrustService } from ${sdkUrl('@robota-sdk/agent-framework/node')};
import { createReadTool } from ${sdkUrl('@robota-sdk/agent-tools/node')};

hardenProductProcess();
const prctl = createRequire(${sourceUrl('packages/agent-cli/package.json')})('koffi')
  .load('libc.so.6')
  .func('int prctl(int option, unsigned long a2, unsigned long a3, unsigned long a4, unsigned long a5)');
const attempt = (run) => { try { run(); return 'ok'; } catch (error) { return error.code ?? error.name; } };
const base = realpathSync(mkdtempSync(join(tmpdir(), 'hardened-battery-')));
try {
  const workspace = join(base, 'workspace');
  const outside = join(base, 'outside');
  mkdirSync(workspace);
  mkdirSync(join(outside, 'elsewhere'), { recursive: true });
  writeFileSync(join(workspace, 'inside.txt'), 'INSIDE-CONTENT');
  writeFileSync(join(outside, 'secret.txt'), 'OUTSIDE-SECRET');
  symlinkSync(join(outside, 'secret.txt'), join(workspace, 'escape.txt'));
  // A workspace's trust identity is its Git root.
  execFileSync('git', ['init', '--quiet'], { cwd: workspace });
  const trust = createNodeWorkspaceTrustService(join(base, 'trust.json'), {
    sessions: '.state/sessions', 'session-logs': '.state/logs', memory: '.state/memory', checkpoints: '.state/checkpoints',
  });
  const access = await trust.grant(workspace);
  const logs = getWorkspaceProjectStateStorage(access.authority, 'session-logs');
  const result = { dumpable: prctl(3, 0, 0, 0, 0), trust: access.status };
  result.write = attempt(() => logs.writeText('nested/run.jsonl', '{"line":1}\\n', 'kernel test'));
  result.onDisk = readFileSync(join(workspace, '.state/logs/nested/run.jsonl'), 'utf8');
  result.readBack = logs.readText('nested/run.jsonl', 'kernel test');
  logs.writeText('removed/inner/run.jsonl', 'x', 'kernel test');
  symlinkSync(join(outside, 'secret.txt'), join(workspace, '.state/logs/removed/inner/planted'));
  result.removal = logs.removeDirectory('removed', 'kernel test').status;
  result.removedOnDisk = existsSync(join(workspace, '.state/logs/removed'));
  result.outsideAfterRemoval = readFileSync(join(outside, 'secret.txt'), 'utf8');
  symlinkSync(join(outside, 'elsewhere'), join(workspace, '.state/logs/linked'));
  result.linkedAncestor = attempt(() => logs.writeText('linked/x.jsonl', 'no', 'kernel test'));
  result.outsideAfterLinkedWrite = readdirSync(join(outside, 'elsewhere'));
  mkdirSync(join(outside, 'elsewhere', 'inner'));
  result.linkedRemoval = attempt(() => logs.removeDirectory('linked/inner', 'kernel test'));
  result.outsideAfterLinkedRemoval = readdirSync(join(outside, 'elsewhere'));
  const read = async (file) => JSON.parse(String((await createReadTool({ cwd: workspace }).execute({ filePath: join(workspace, file) })).data));
  const inside = await read('inside.txt');
  const escape = await read('escape.txt');
  result.readInside = inside.success === true && inside.output.includes('INSIDE-CONTENT');
  result.readEscape = escape.success === true || escape.output.includes('OUTSIDE-SECRET');
  process.stdout.write('result ' + JSON.stringify(result) + '\\n');
} finally {
  rmSync(base, { recursive: true, force: true });
}
`,
  );

  /**
   * The shipped CommonJS wrapper, copied beside a stand-in for the module graph it imports: whatever
   * the wrapper does before that import is all the stand-in process has seen.
   */
  wrapper = join(scratch, 'wrapper', 'bin', 'agent.cjs');
  mkdirSync(join(scratch, 'wrapper', 'bin'), { recursive: true });
  mkdirSync(join(scratch, 'wrapper', 'dist', 'node'), { recursive: true });
  mkdirSync(join(scratch, 'wrapper', 'node_modules'), { recursive: true });
  writeFileSync(join(scratch, 'wrapper', 'package.json'), '{"type":"module"}\n');
  copyFileSync(join(root, 'packages/agent-cli/bin/agent.cjs'), wrapper);
  writeFileSync(
    join(scratch, 'wrapper', 'dist', 'node', 'bin.js'),
    `const applied = 'n/a';\n${INSPECTOR_REPORT}${READY}`,
  );
  symlinkSync(
    dirname(createRequire(import.meta.url).resolve('koffi')),
    join(scratch, 'wrapper', 'node_modules', 'koffi'),
    'dir',
  );
});

const children: ChildProcessWithoutNullStreams[] = [];
afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
  rmSync(scratch, { recursive: true, force: true });
});

interface IStarted {
  readonly pid: number;
  readonly applied: string;
}

/** Spawns a same-user process of this test's own, holding a value only its environment has. */
function spawnSameUser(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = {},
): ChildProcessWithoutNullStreams {
  const child = spawn(process.execPath, [...argv], {
    env: { ...process.env, HARDENING_TEST_SECRET: 'kernel-test-value', ...env },
  });
  children.push(child);
  return child;
}

/** Starts a same-user process and resolves once it reports ready; `applied` is what it reported. */
function startProcess(argv: readonly string[]): Promise<IStarted> {
  return new Promise((resolve, reject) => {
    const child = spawnSameUser(argv);
    let output = '';
    let errors = '';
    child.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString('utf8');
    });
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
      const ready = /^ready (\S+)$/mu.exec(output);
      if (ready !== null && child.pid !== undefined)
        resolve({ pid: child.pid, applied: ready[1] ?? '' });
    });
    child.on('error', reject);
    child.on('close', (code) =>
      reject(new Error(`entry exited with ${code} before it was ready: ${errors}`)),
    );
  });
}

const TSX = [
  '--import',
  join(root, 'node_modules/tsx/dist/loader.mjs'),
  '--conditions=product-source',
];

function startEntry(mode: 'harden' | 'product' | 'control'): Promise<IStarted> {
  return startProcess([...TSX, entry, mode]);
}

function readProcFile(pid: number, name: string): 'readable' | string {
  try {
    readFileSync(`/proc/${pid}/${name}`);
    return 'readable';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? 'unknown';
  }
}

/**
 * Signals a process started from `argv`, with an inspector port of the system's choosing should one
 * open, and reports that with whether this user could read its environment while it ran.
 */
async function signalInspector(argv: readonly string[]) {
  let environ = 'not looked at';
  const outcome = await signalOnceReady(
    spawnSameUser(argv, { NODE_OPTIONS: '--inspect-port=0' }),
    (pid) => {
      environ = readProcFile(pid, 'environ');
    },
  );
  return { environ, ...outcome };
}

const CLOSED_AND_UNREADABLE = {
  environ: 'EACCES',
  heldBy: 'listener',
  inspectorUrl: 'none',
  announced: false,
} as const;

const suite =
  skipReason === undefined
    ? 'same-user inspection hardening on a real kernel'
    : `same-user inspection hardening on a real kernel (cannot run here: ${skipReason})`;

describe.skipIf(skipReason !== undefined)(suite, () => {
  it('refuses another process of the same user /proc/<pid>/environ once hardened', async () => {
    const control = await startEntry('control');
    const hardened = await startEntry('harden');

    expect(control.applied).toBe('false');
    expect(readProcFile(control.pid, 'environ')).toBe('readable');
    expect(hardened.applied).toBe('true');
    expect(readProcFile(hardened.pid, 'environ')).toBe('EACCES');
  });

  it('leaves what other tools read to find a process alive and identify it', async () => {
    const hardened = await startEntry('harden');

    expect(hardened.applied).toBe('true');
    for (const name of ['stat', 'status', 'cmdline']) {
      expect(readProcFile(hardened.pid, name)).toBe('readable');
    }
    expect(() => process.kill(hardened.pid, 0)).not.toThrow();
  });

  it('still reads through the Read tool and writes trusted project state once hardened', async () => {
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [...TSX, battery]);
      children.push(child);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
      child.on('error', reject);
      // The end of the process can precede the last of its output, not the end of its pipes.
      child.on('close', (code) => (code === 0 ? resolve(stdout) : reject(new Error(stderr))));
    });
    const result = JSON.parse(/^result (.+)$/mu.exec(output)?.[1] ?? '{}') as Record<
      string,
      unknown
    >;

    expect(result).toEqual({
      dumpable: 0,
      trust: 'trusted',
      write: 'ok',
      onDisk: '{"line":1}\n',
      readBack: '{"line":1}\n',
      removal: 'removed',
      removedOnDisk: false,
      outsideAfterRemoval: 'OUTSIDE-SECRET',
      linkedAncestor: 'WORKSPACE_AUTHORITY_REQUIRED',
      outsideAfterLinkedWrite: [],
      linkedRemoval: 'WORKSPACE_AUTHORITY_REQUIRED',
      outsideAfterLinkedRemoval: ['inner'],
      readInside: true,
      readEscape: false,
    });
  });

  it('opens no inspector on SIGUSR1 in a process the product entry hardened', async () => {
    expect(await signalInspector([...TSX, entry, 'product'])).toEqual(CLOSED_AND_UNREADABLE);
  });

  it('is applied by the executable wrapper before the module graph it loads', async () => {
    expect(await signalInspector([wrapper])).toEqual(CLOSED_AND_UNREADABLE);
  });
});
