#!/usr/bin/env node
/**
 * Under a compiled Bun executable the workflow regex node (`text-replace`) does its pattern matching in a child
 * process: a regex running on a worker thread cannot be stopped, so the executable starts itself again
 * (`BUN_BE_BUN=1 <executable> -e <bootstrap>`) and kills that child when the node times out. Nothing but a
 * compiled executable reaches that code, so the Node tests cannot cover it. This runs workflows through the
 * packaged executable and checks, in order:
 *
 *   1. an ordinary regex operation succeeds;
 *   2. a quadratic pattern on a hostile input ends as the node's timeout refusal: not a hang, a crash, an
 *      isolation error or a silent pass;
 *   3. during such a run the executable had a child process carrying the worker bootstrap, so the path under
 *      test is the child-process worker and not something that merely looks like it;
 *   4. no worker process is left behind, and a following independent run succeeds.
 *
 * No run is judged by how long it took. Unless something stops it, the hostile match goes on far past every limit
 * here, so a run that ends was stopped, and so was a worker that was matching and is gone.
 *
 * The product offers no signal of its worker's start that a check could rely on, so the worker is looked for in the
 * process table. It is there for as long as the node's timeout lets it. When a short run ended unseen, the next one
 * keeps its worker for the whole hang bound: only a table that cannot be read within that bound hides it.
 *
 * The pattern is quadratic on purpose. JavaScriptCore gives up on an exponential pattern such as `^(a+)+$` after
 * about half a second and reports "no match", so that pattern races any timeout instead of exercising it.
 *
 *   node scripts/e2e-regex-worker.mjs <agent-executable>
 */

import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  approveOnTerminal,
  HANG_BOUND_MS,
  limitTimer,
  resolveNativeFixtureWorkspace,
  stopFixtureBroker,
} from './e2e-native-file-authority.mjs';
import { fixtureProcessEnvironment } from './product-fixture-environment.mjs';

/** Appears in a child's command line only through the regex worker bootstrap (`boundedRegexReplace`). */
export const WORKER_MARKER = 'boundedRegexReplace';

/** A node's own timeout may be the hang bound, and its run has as long again for everything else. */
const RUN_LIMIT_MS = 2 * HANG_BOUND_MS;
/** The node's timeout in the hostile run, and in the one that follows when nobody saw the worker of the first. */
const HOSTILE_TIMEOUTS_MS = [3_000, HANG_BOUND_MS];
/**
 * `\s*$` retries from every leading space and scans to the end each time: the work grows with the square of the
 * run. A fifth of this keeps a fast machine busy for the hang bound, and this takes 25 times as long.
 */
const HOSTILE_INPUT = `${' '.repeat(3_000_000)}x`;

/**
 * One node between an input and an output, as the workflow file holds it. `timeoutMs` is the node's own limit.
 */
export function regexWorkflow({ text, search, flags = '', replacement, timeoutMs }) {
  return {
    dagId: 'regex-worker-e2e',
    version: 1,
    status: 'draft',
    nodes: [
      { nodeId: 'input', nodeType: 'input', dependsOn: [], config: { text } },
      {
        nodeId: 'regex',
        nodeType: 'text-replace',
        dependsOn: ['input'],
        timeoutMs,
        config: { search, flags, useRegex: true, replacement },
      },
      { nodeId: 'after', nodeType: 'text-output', dependsOn: ['regex'], config: {} },
    ],
    edges: [
      { from: 'input', to: 'regex', bindings: [{ outputKey: 'text', inputKey: 'text' }] },
      { from: 'regex', to: 'after', bindings: [{ outputKey: 'text', inputKey: 'text' }] },
    ],
  };
}

/**
 * Rows of `ps -o pid= -o ppid= -o command=`. A row starts with two integers; a command line that itself contains
 * line breaks continues on the lines after it.
 */
export function parseProcessTable(output) {
  const rows = [];
  for (const line of output.split(/\r?\n/u)) {
    const start = /^\s*(\d+)\s+(\d+)\s?(.*)$/u.exec(line);
    if (start) rows.push({ pid: Number(start[1]), ppid: Number(start[2]), command: start[3] });
    else if (rows.length > 0) rows.at(-1).command += `\n${line}`;
  }
  return rows;
}

const WINDOWS_QUERY = [
  '$ErrorActionPreference = "Stop"',
  '$ProgressPreference = "SilentlyContinue"',
  '$rows = Get-CimInstance Win32_Process -Filter ("Name = \'" + $env:E2E_WORKER_IMAGE + "\'") |',
  '  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:E2E_WORKER_MARKER) } |',
  '  ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId } }',
  'if ($rows) { ConvertTo-Json -Compress -InputObject @($rows) }',
].join('\n');

const execute = promisify(execFile);

async function readProcessTable(command, args, options) {
  try {
    return (await execute(command, args, { timeout: HANG_BOUND_MS, ...options })).stdout;
  } catch (error) {
    throw failure('The process table could not be read.', `${error.message}\n${error.stdout}\n${error.stderr}`);
  }
}

/** The processes of `binary` that carry the regex worker bootstrap: `[{ pid, ppid }]`. */
export async function workerProcesses(binary) {
  const image = basename(binary);
  if (process.platform === 'win32') {
    const encoded = Buffer.from(WINDOWS_QUERY, 'utf16le').toString('base64');
    const stdout = await readProcessTable(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        env: { ...process.env, E2E_WORKER_IMAGE: image, E2E_WORKER_MARKER: WORKER_MARKER },
      },
    );
    return stdout.trim() === '' ? [] : JSON.parse(stdout);
  }
  const stdout = await readProcessTable(
    'ps',
    ['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'command='],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return parseProcessTable(stdout)
    .filter(({ command }) => command.includes(WORKER_MARKER) && command.includes(image))
    .map(({ pid, ppid }) => ({ pid, ppid }));
}

function killProcess(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

/** Leaves no busy process behind a check that failed. */
async function killWorkers({ binary, listWorkers }) {
  for (const { pid } of await listWorkers(binary)) killProcess(pid);
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function failure(label, detail) {
  return new Error(`${label}\n${detail}`);
}

/**
 * Runs `/workflows run <file>` in print mode and records workers observed as this process's children.
 * A run that reaches its limit is killed and flagged.
 */
async function runWorkflow(context, file) {
  const child = spawn(
    context.binary,
    ['-p', `/workflows run ${file}`, '--output-format', 'json', '--no-session-persistence'],
    {
      cwd: context.workspace,
      env: context.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  let overran = false;
  const cancelLimit = context.schedule(() => {
    overran = true;
    if (child.pid !== undefined) killProcess(child.pid);
  }, RUN_LIMIT_MS, 'run');
  let exited = false;
  const closed = new Promise((resolveClosed) => {
    // A look at the process table may still be under way: the limit is off as soon as the run has ended.
    const end = (outcome) => {
      cancelLimit();
      exited = true;
      resolveClosed(outcome);
    };
    child.once('error', (error) => {
      stderr += String(error);
      end({ status: null, signal: null });
    });
    child.once('close', (status, signal) => end({ status, signal }));
  });
  const workers = new Set();
  while (!exited) {
    for (const { pid, ppid } of await context.listWorkers(context.binary)) {
      if (ppid === child.pid) workers.add(pid);
    }
    await Promise.race([closed, sleep(100)]);
  }
  const { status, signal } = await closed;
  return { status, signal, stdout, stderr, overran, workers };
}

/** The `{ type, result, subtype }` envelope print mode writes with `--output-format json`. */
function envelopeOf(run, label) {
  const lines = run.stdout.split(/\r?\n/u).filter((line) => line.trim() !== '');
  try {
    return JSON.parse(lines.at(-1) ?? '');
  } catch {
    throw failure(`${label}: print mode wrote no JSON envelope.`, describe(run));
  }
}

function describe(run) {
  return (
    `status ${String(run.status)} signal ${String(run.signal)}` +
    `${run.overran ? ` (killed: it did not end within ${RUN_LIMIT_MS}ms)` : ''}\n` +
    `stdout:\n${run.stdout.slice(0, 2000)}\nstderr:\n${run.stderr.slice(0, 2000)}`
  );
}

/** Waits until no worker of the binary is left. One that nothing stopped is still there at the limit. */
async function expectNoWorkerLeft({ binary, listWorkers, schedule }, label) {
  let over = false;
  const cancelLimit = schedule(() => { over = true; }, HANG_BOUND_MS, 'leftover');
  let left = await listWorkers(binary);
  while (left.length > 0 && !over) {
    await sleep(250);
    left = await listWorkers(binary);
  }
  cancelLimit();
  if (left.length > 0) {
    const pids = left.map(({ pid }) => pid).join(', ');
    throw failure(`${label}: regex worker process(es) ${pids} outlived the run.`, '');
  }
}

/** Verdict on the catastrophic run; throws unless it ended as the refusal of the node's `timeoutMs`. */
export function assertHostileRun(run, timeoutMs) {
  if (run.overran) throw failure('The hostile run hung.', describe(run));
  const envelope = envelopeOf(run, 'Hostile run');
  const refusal =
    /^Workflow failed \(\d+ms\): regex: Task execution timed out after (\d+)ms$/u.exec(
      envelope.result ?? '',
    );
  if (run.status !== 1 || envelope.subtype !== 'error' || refusal === null) {
    throw failure(
      `The hostile run did not end as the node's timeout refusal (a crash, an isolation error or a silent pass looks different).`,
      describe(run),
    );
  }
  // The worker reports the remaining deadline after setup, not necessarily the configured timeout.
  const limitMs = Number(refusal[1]);
  if (limitMs <= 0 || limitMs > timeoutMs) {
    throw failure(`The refusal names ${limitMs}ms against a ${timeoutMs}ms timeout.`, describe(run));
  }
}

/**
 * `listWorkers(binary)` reads the process table; `schedule(expire, ms, step)` arms the limit of the trust question,
 * of each `run` and of each wait for a `leftover` worker, returning its cancel.
 */
export async function runRegexWorkerE2e(binaryPath, options = {}) {
  const {
    listWorkers = workerProcesses,
    schedule = limitTimer,
    hostileTimeoutsMs = HOSTILE_TIMEOUTS_MS,
    hostileInput = HOSTILE_INPUT,
  } = options;
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-regex-worker-')));
  // The worker deliberately drops inherited environment variables. A per-fixture executable name
  // still identifies its workers after reparenting without selecting another run's processes.
  const binary = join(root, `regex-worker-${randomUUID()}${extname(binaryPath)}`);
  const home = join(root, 'home');
  // Reassigned once the repository exists: see below.
  let workspace = join(root, 'workspace');
  const env = fixtureProcessEnvironment(home);
  const context = { binary, workspace, env, listWorkers, schedule };
  const cli = (args) =>
    spawnSync(binary, args, { cwd: workspace, env, encoding: 'utf8', timeout: HANG_BOUND_MS });
  const writeWorkflow = (name, definition) =>
    writeFileSync(join(workspace, name), JSON.stringify(definition));
  try {
    copyFileSync(resolve(binaryPath), binary);
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const git = spawnSync('git', ['init', '--quiet'], { cwd: workspace, env, encoding: 'utf8' });
    if (git.status !== 0) throw failure('git init failed.', `${git.stdout}\n${git.stderr}`);
    // Workspace trust is keyed by paths the product derives from the directory it is started in. Windows
    // reports a temporary directory by its 8.3 short name (`RUNNER~1`), which Node's `realpathSync` keeps and
    // git expands, so the CLI is started in the root as git names it, as the native file authority fixture does.
    workspace = resolveNativeFixtureWorkspace(workspace, env);
    context.workspace = workspace;

    const trust = await approveOnTerminal(binary, ['trust', '--yes'], workspace, env, schedule);
    // The terminal can be torn down before its last output is read, so the outcome is asked for through a pipe.
    const trusted = trust.status === 0 ? cli(['trust', 'status']) : undefined;
    if (!/Workspace trust: trusted/u.test(trusted?.stdout ?? '')) {
      throw failure(
        'trust --yes failed.',
        `${trust.stdout}\n${trusted?.stdout ?? ''}${trusted?.stderr ?? ''}\nworkspace given to the CLI: ${workspace}`,
      );
    }
    // Print mode needs a configured provider to start. A local one whose address is never dialled: a workflow
    // file runs without a model.
    const provider = cli([
      '--configure-provider',
      'offline',
      '--type',
      'gemma',
      '--base-url',
      'http://127.0.0.1:9',
      '--model',
      'offline-fixture',
      '--set-current',
    ]);
    if (provider.status !== 0) {
      throw failure('provider setup failed.', `${provider.stdout}\n${provider.stderr}`);
    }

    writeWorkflow(
      'ordinary.json',
      regexWorkflow({
        text: 'robota 3 workers 42',
        search: '\\d+',
        flags: 'g',
        replacement: '#',
        timeoutMs: HANG_BOUND_MS,
      }),
    );

    const expectOrdinary = (run, label) => {
      const envelope = envelopeOf(run, label);
      if (
        run.overran ||
        run.status !== 0 ||
        envelope.subtype !== 'success' ||
        !/^Workflow completed in \d+ms\./u.test(envelope.result ?? '') ||
        !(envelope.result ?? '').includes('"regex.text": "robota # workers #"')
      ) {
        throw failure(`${label}: the ordinary regex operation did not succeed.`, describe(run));
      }
    };

    expectOrdinary(await runWorkflow(context, 'ordinary.json'), 'Ordinary run');
    await expectNoWorkerLeft(context, 'Ordinary run');

    let hostile;
    for (const timeoutMs of hostileTimeoutsMs) {
      writeWorkflow(
        'hostile.json',
        regexWorkflow({ text: hostileInput, search: '\\s*$', replacement: '', timeoutMs }),
      );
      hostile = await runWorkflow(context, 'hostile.json');
      assertHostileRun(hostile, timeoutMs);
      await expectNoWorkerLeft(context, 'Hostile run');
      if (hostile.workers.size > 0) break;
    }
    if (hostile.workers.size === 0) {
      throw failure(
        `No hostile run had a regex worker child process (a command line carrying ${WORKER_MARKER}); the case did not reach the compiled-binary worker.`,
        describe(hostile),
      );
    }

    expectOrdinary(await runWorkflow(context, 'ordinary.json'), 'Run after the hostile one');
    await expectNoWorkerLeft(context, 'Run after the hostile one');

    return (
      `regex-worker=passed; worker=child process(es) ${[...hostile.workers].join(',')}; ` +
      'hostile=timeout refusal; leaked=0; recovery=passed'
    );
  } finally {
    await killWorkers(context).catch(() => undefined);
    await stopFixtureBroker(env);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [binaryPath] = process.argv.slice(2);
    if (!binaryPath) throw new Error('Usage: e2e-regex-worker.mjs <agent-executable>');
    process.stdout.write(`${await runRegexWorkerE2e(binaryPath)}\n`, () => process.exit(0));
  } catch (error) {
    process.stderr.write(
      `regex-worker e2e: ${error instanceof Error ? error.message : String(error)}\n`,
      () => process.exit(1),
    );
  }
}
