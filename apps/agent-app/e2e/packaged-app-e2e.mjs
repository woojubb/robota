// Check the packaged desktop app itself, after `electron-builder --dir`: the fuse wire the packager wrote into the
// binary, that a launch asking for Chromium remote debugging exits before it opens anything, and that a normal launch
// loads the whole main process and opens its window.
// Usage: node e2e/packaged-app-e2e.mjs [path to the packaged .app or executable]
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fuseMismatches, getCurrentFuseWire } from './electron-fuses.mjs';
import { buildProductTestEnvironment, readDesktopTestIdentity } from './product-fixture.mjs';
import { REMOTE_DEBUGGING_REFUSED_EXIT_CODE } from '../dist/electron/launch-guard.js';
import { stopFixtureBroker } from '../../../packages/agent-cli/scripts/e2e-native-file-authority.mjs';

// A refused launch exits as soon as the main script runs (about a second cold on an M-series Mac), and a normal one
// opens its window soon after; only a launch that does neither waits the budget out, so it is sized for a slow CI
// runner rather than for speed.
const LAUNCH_BUDGET_MS = 30_000;

const appDirectory = join(dirname(fileURLToPath(import.meta.url)), '..');
const identity = readDesktopTestIdentity(join(appDirectory, 'dist', 'electron'));
if (!identity) throw new Error('Generated desktop product identity not found.');

/** The packaged app electron-builder wrote for this host, as `{ fuseTarget, executable, runtime }`. */
function packagedApp(override) {
  const name = `${identity.identity.cliName}-desktop`;
  const runtimeName = `${identity.identity.desktopExecutableName}${process.platform === 'win32' ? '.exe' : ''}`;
  const arch = process.arch === 'x64' ? '' : `-${process.arch}`;
  const release = join(appDirectory, 'release');
  if (process.platform === 'darwin') {
    const bundle = override ?? join(release, `mac${arch}`, `${name}.app`);
    return {
      fuseTarget: bundle,
      executable: join(bundle, 'Contents', 'MacOS', name),
      runtime: join(bundle, 'Contents', 'Resources', runtimeName),
    };
  }
  const executable =
    override ??
    join(release, `${process.platform === 'win32' ? 'win' : 'linux'}${arch}-unpacked`, `${name}${process.platform === 'win32' ? '.exe' : ''}`);
  return { fuseTarget: executable, executable, runtime: join(dirname(executable), 'resources', runtimeName) };
}

const app = packagedApp(process.argv[2]);
if (!existsSync(app.executable)) throw new Error(`Packaged app not found: ${app.executable}`);

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const portOpen = (port) =>
  new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => (socket.destroy(), resolve(true)));
    socket.once('error', () => resolve(false));
  });

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The command lines of every process below `pid`: on Linux, Chromium's renderers are children of its zygote. */
function descendantCommands(pid) {
  const rows = process.platform === 'win32'
    ? JSON.parse(execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    )).map((row) => [row.ProcessId, row.ParentProcessId, row.CommandLine ?? ''])
    : execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\n')
      .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line))
      .filter(Boolean)
      .map((match) => [Number(match[1]), Number(match[2]), match[3]]);
  const descendants = new Set([pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [child, parent] of rows) {
      if (descendants.has(parent) && !descendants.has(child)) {
        descendants.add(child);
        grew = true;
      }
    }
  }
  return rows.filter(([child]) => child !== pid && descendants.has(child)).map(([, , command]) => command);
}

/** Start the packaged app with `args` and `env`; report how it ended and its output, and leave nothing running. */
function startApp(args, env, stdio = ['ignore', 'pipe', 'pipe']) {
  const child = spawn(app.executable, args, { env, stdio });
  const run = { child, env, output: '', ended: undefined };
  child.stdout.on('data', (chunk) => (run.output += chunk));
  child.stderr.on('data', (chunk) => (run.output += chunk));
  run.exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve((run.ended = { code, signal }))));
  run.stop = async () => {
    if (run.ended) return;
    // Windows keeps Chromium's helpers, and the folders they hold, alive past the main process unless the tree goes.
    if (process.platform === 'win32') {
      try { execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }); }
      catch { child.kill('SIGKILL'); }
    } else child.kill('SIGKILL');
    await run.exited;
  };
  return run;
}

const baseEnvironment = (home) => ({
  PATH: process.env.PATH ?? '',
  HOME: home,
  USERPROFILE: home,
  ELECTRON_ENABLE_LOGGING: '1',
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
});

/** Launch with `args` and a throwaway HOME; report how it ended and whether remote debugging came up meanwhile. */
async function launchRefused(args, { port, pipes = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'packaged-app-home-'));
  // --remote-debugging-pipe speaks over file descriptors 3 and 4.
  const run = startApp(args, baseEnvironment(home), ['ignore', 'pipe', 'pipe', ...(pipes ? ['pipe', 'pipe'] : [])]);
  let debuggerUp = false;
  const deadline = Date.now() + LAUNCH_BUDGET_MS;
  while (!run.ended && Date.now() < deadline) {
    await Promise.race([run.exited, pause(250)]);
    if (/DevTools listening/u.test(run.output) || (port !== undefined && (await portOpen(port)))) debuggerUp = true;
  }
  const { ended } = run;
  await run.stop();
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  return { ended, debuggerUp, output: run.output };
}

/**
 * Launch as a person would, on a folder the app reopens from its recent list, and report whether its main window came
 * up (a renderer process of its own) while it kept running. The window then runs its bundled CLI in that folder: a
 * trust check, and a daemon start where the CLI asks no question. Those runs are let finish, and the daemon and the
 * trust broker are stopped afterwards, so nothing the launch started outlives the check.
 */
async function launchNormally() {
  const root = mkdtempSync(join(tmpdir(), 'packaged-app-launch-'));
  const fixture = buildProductTestEnvironment(join(root, 'product'), identity);
  const workspace = join(root, 'workspace');
  const desktopData = join(fixture.environment.PRODUCT_USER_STATE_DIR, 'desktop');
  mkdirSync(workspace);
  mkdirSync(desktopData, { recursive: true });
  writeFileSync(join(desktopData, 'recent-folders.json'), JSON.stringify([workspace]));
  const run = startApp([], { ...fixture.environment, ...baseEnvironment(root) });
  let windowOpened = false;
  let ended;
  try {
    const deadline = Date.now() + LAUNCH_BUDGET_MS;
    while (!run.ended && !windowOpened && Date.now() < deadline) {
      await Promise.race([run.exited, pause(250)]);
      windowOpened = !run.ended && descendantCommands(run.child.pid).some((command) => command.includes('--type=renderer'));
    }
    for (let idle = 0; windowOpened && !run.ended && idle < 2 && Date.now() < deadline;) {
      await Promise.race([run.exited, pause(250)]);
      idle = descendantCommands(run.child.pid).some((command) => command.includes(app.runtime)) ? 0 : idle + 1;
    }
    ({ ended } = run);
  } finally {
    await run.stop();
    // A runtime that cannot run here (a placeholder in a local build) has started nothing to stop.
    await new Promise((resolve) =>
      execFile(app.runtime, ['daemon', 'stop'], { cwd: workspace, env: run.env, timeout: 30_000 }, () => resolve()));
    await stopFixtureBroker(fixture.environment);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  return { windowOpened, ended, output: run.output };
}

let ok = true;
const check = (label, cond, detail) => {
  console.log(`${cond ? '✓' : '✗'} ${label}`);
  if (!cond) {
    ok = false;
    if (detail) console.log(`  ${detail.replaceAll('\n', '\n  ')}`);
  }
};
const tail = (output) => output.split('\n').slice(-8).join('\n');

const mismatches = fuseMismatches(await getCurrentFuseWire(app.fuseTarget));
check('packaged binary carries every intended Electron fuse', mismatches.length === 0, mismatches.join('\n'));

const port = await freePort();
for (const [label, args, options] of [
  ['--remote-debugging-port=<port>', [`--remote-debugging-port=${port}`], { port }],
  ['--remote-debugging-port <port>', ['--remote-debugging-port', String(port)], { port }],
  ['--remote-debugging-pipe', ['--remote-debugging-pipe'], { pipes: true }],
]) {
  const { ended, debuggerUp, output } = await launchRefused(args, options);
  check(
    `${label}: the packaged app refuses to start and opens no DevTools endpoint`,
    ended?.code === REMOTE_DEBUGGING_REFUSED_EXIT_CODE && !debuggerUp,
    `exit ${ended ? JSON.stringify(ended) : 'none (killed)'}; DevTools endpoint ${debuggerUp ? 'opened' : 'not seen'}\n${tail(output)}`,
  );
}

const normal = await launchNormally();
check(
  'a normal launch loads the packaged main process, opens its window and keeps running',
  normal.windowOpened && !normal.ended,
  `window ${normal.windowOpened ? 'opened' : 'not seen'}; exit ${normal.ended ? JSON.stringify(normal.ended) : 'none (killed)'}\n${tail(normal.output)}`,
);

console.log(ok ? '\npackaged app e2e PASSED' : '\npackaged app e2e FAILED');
process.exit(ok ? 0 : 1);
