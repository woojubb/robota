// Interactive-terminal check for the private native-runtime CLI entry: drives the real TUI in a
// pseudo-terminal through two turns of one conversation (the second needs the first's context) and
// exits. The native runtime must keep one process across both turns.
//
// Environment:
//   ROBOTA_REPO           the checkout to run from (its dependencies installed)
//   NATIVE_ROOT           the native runtime install root
//   NATIVE_RUNTIME_TOKEN  the subscription token; never printed, logged or written; scrubbed from output
//   NATIVE_MODEL          default claude-haiku-5-5
//   SDK_HOOK_PACKAGES     SDK packages to resolve to workspace source (default agent-framework,agent-ui-terminal; "none" for no hook)
//   KEEP_SCRATCH=1        keep the disposable directories
// Writes result-tui.json next to this script.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const STARTED = Date.now();
const fail = (message) => {
  process.stderr.write(`tui-run.mjs: ${message}\n`);
  process.exit(2);
};
const REPO = process.env.ROBOTA_REPO;
const NATIVE_ROOT = process.env.NATIVE_ROOT;
const credential = process.env.NATIVE_RUNTIME_TOKEN;
if (!REPO || !NATIVE_ROOT) fail('set ROBOTA_REPO and NATIVE_ROOT');
if (!credential) fail('NATIVE_RUNTIME_TOKEN is not in the environment');
if (process.platform !== 'darwin') fail('the native runtime sandbox exists only on macOS');
const MODEL = process.env.NATIVE_MODEL ?? 'claude-haiku-5-5';
const hookPackages = process.env.SDK_HOOK_PACKAGES ?? 'agent-framework,agent-ui-terminal';
const CREDENTIAL_VARIABLE = 'NATIVE_RUNTIME_TOKEN';
const TURN_TIMEOUT = 240_000;
const NODE = process.execPath;

const repoRequire = createRequire(join(REPO, 'packages/agent-cli/package.json'));
const TSX = dirname(repoRequire.resolve('tsx/package.json'));
const { spawn: spawnPty } = repoRequire('@homebridge/node-pty-prebuilt-multiarch');

const scratch = realpathSync(mkdtempSync('/tmp/native-tui-run-'));
const home = join(scratch, 'home');
const state = join(scratch, 'state');
const temporary = join(scratch, 'tmp');
const workspace = join(scratch, 'workspace');
for (const directory of [home, state, temporary, workspace]) mkdirSync(directory, { recursive: true, mode: 0o700 });
const ALPHA = `ALPHA-${randomBytes(3).toString('hex')}`;
const BETA = `BETA-${randomBytes(3).toString('hex')}`;
mkdirSync(join(workspace, 'notes'));
writeFileSync(join(workspace, 'notes', 'alpha.txt'), `${ALPHA}\n`);
writeFileSync(join(workspace, 'notes', 'beta.txt'), `${BETA}\n`);
const gitEnv = { PATH: '/usr/bin:/bin', HOME: home };
for (const args of [
  ['init', '-q', '-b', 'main'],
  ['add', '.'],
  ['-c', 'user.name=acceptance', '-c', 'user.email=acceptance@localhost', 'commit', '-q', '-m', 'Scratch workspace'],
])
  execFileSync('/usr/bin/git', ['-C', workspace, ...args], { env: gitEnv });
writeFileSync(join(state, 'settings.json'), `${JSON.stringify({
  autoCompactThreshold: false,
  permissions: { allow: ['Read'] },
  currentProvider: 'native',
  providers: { native: { type: 'native-runtime', model: MODEL, apiKey: `$ENV:${CREDENTIAL_VARIABLE}` } },
}, null, 2)}\n`);

const secrets = [credential];
const redact = (value) => {
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of secrets) if (secret) text = text.split(secret).join('<redacted>');
  return text.split(scratch).join('<scratch>');
};
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[()][B0]|[\x00-\x08\x0b-\x1f]/g;
const plain = (text) => text.replace(ANSI, '');
const squeezed = (text) => plain(text).replace(/\s+/g, '');
const processTable = () =>
  execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n').map((line) => /^\s*(\d+)\s+(.*)$/u.exec(line)).filter(Boolean)
    .map((match) => ({ pid: Number(match[1]), command: match[2] }));
const nativePids = () =>
  processTable().filter((row) => row.command.startsWith(NATIVE_ROOT) && row.command.includes('/claude ')).map((row) => row.pid);

const hook = hookPackages === 'none'
  ? []
  : ['--import', `${pathToFileURL(join(HERE, 'workspace-sdk-hook.mjs')).href}?repo=${encodeURIComponent(REPO)}&packages=${encodeURIComponent(hookPackages)}`];
const args = [
  '--require', join(TSX, 'dist/cjs/index.cjs'),
  '--import', pathToFileURL(join(TSX, 'dist/esm/index.mjs')).href,
  ...hook,
  '--conditions=product-source',
  join(REPO, 'packages/agent-provider-native-runtime/src/cli-entry.ts'),
  '--native-root', NATIVE_ROOT,
  '--restricted-workspace',
];
const environment = {
  PATH: `${dirname(NODE)}:/usr/bin:/bin`,
  HOME: home,
  TMPDIR: temporary,
  ROBOTA_USER_STATE_DIR: state,
  ROBOTA_TELEMETRY_ENABLED: '0',
  TERM: 'xterm-256color',
  LANG: 'en_US.UTF-8',
  [CREDENTIAL_VARIABLE]: credential,
};
const record = {
  mode: 'real-tui',
  startedAt: new Date(STARTED).toISOString(),
  commit: execFileSync('/usr/bin/git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  dirty: execFileSync('/usr/bin/git', ['-C', REPO, 'status', '--porcelain'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length,
  hookPackages,
  model: MODEL,
  invocation: redact(['/usr/bin/env', '-i', ...Object.entries(environment).map(([k, v]) => (k === CREDENTIAL_VARIABLE ? `${k}=<redacted>` : `${k}=${v}`)), NODE, ...args].join(' '))
    .split(REPO).join('<repo>').split(NATIVE_ROOT).join('<native-root>').split(TSX).join('<tsx>'),
  turns: [],
};

const pty = spawnPty(NODE, args, { name: 'xterm-256color', cols: 160, rows: 50, cwd: workspace, env: environment });
let output = '';
let exited;
pty.onData((chunk) => { output += chunk; });
const exitedPromise = new Promise((resolve) => pty.onExit((event) => { exited = event; resolve(event); }));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeout, label) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    if (exited) throw new Error(`the TUI exited while waiting for ${label}: ${JSON.stringify(exited)}`);
    await pause(250);
  }
  throw new Error(`timed out waiting for ${label}`);
}
async function type(text) {
  for (const key of text) { pty.write(key); await pause(12); }
  await pause(300);
  pty.write('\r');
}
async function turn(label, prompt, marker) {
  const from = output.length;
  const startedAt = Date.now();
  await type(prompt);
  let error;
  try {
    await waitFor(() => squeezed(output.slice(from)).includes(marker.replace(/\s+/g, '')), TURN_TIMEOUT, label);
  } catch (caught) {
    error = String(caught?.message ?? caught);
  }
  await pause(1500);
  record.turns.push({
    label,
    prompt: redact(prompt),
    marker,
    matched: error === undefined,
    error,
    durationMs: Date.now() - startedAt,
    nativePids: nativePids(),
    screenTail: redact(plain(output.slice(from)).replace(/\s+\n/g, '\n')).slice(-1500),
  });
  return error === undefined;
}

try {
  // Ready once the prompt area is drawn and the startup notices settled.
  await waitFor(() => plain(output).length > 200, 120_000, 'the TUI to draw');
  // First-run questions come before the prompt: skip each with Enter.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && !plain(output).includes('Type a message')) {
    if (/Choose \[\d-\d\][^\n]*:\s*$/u.test(plain(output).trimEnd() + ' ')) {
      pty.write('\r');
      await pause(1500);
    }
    await pause(500);
  }
  await waitFor(() => plain(output).includes('Type a message'), 60_000, 'the prompt input');
  await pause(2000);
  record.startupScreen = redact(plain(output)).slice(-2500);
  const first = await turn('first', `Use the Read tool to read notes/alpha.txt, then reply with exactly: TUI_ONE <its code word>`, `TUI_ONE ${ALPHA}`);
  if (first)
    await turn('second', `Use the Read tool to read notes/beta.txt, then reply with exactly: TUI_TWO <the alpha code word from before>+<the beta code word>`, `TUI_TWO ${ALPHA}+${BETA}`);
} catch (error) {
  record.error = redact(String(error?.stack ?? error)).slice(0, 3000);
} finally {
  if (!exited) {
    pty.write('\x03');
    await pause(800);
    pty.write('\x03');
    await Promise.race([exitedPromise, pause(15_000)]);
    if (!exited) pty.kill('SIGKILL');
  }
  await pause(1500);
  record.exit = exited ?? null;
  record.nativeAfterExit = nativePids();
}

// The saved session record: the conversation the TUI kept.
try {
  const sessions = join(state, 'sessions');
  const files = readdirSync(sessions).filter((name) => /^session_.*\.json$/u.test(name));
  record.sessions = files.map((name) => {
    const saved = JSON.parse(readFileSync(join(sessions, name), 'utf8'));
    const messages = saved.messages ?? saved.history ?? [];
    return { roles: messages.map((message) => message.role), userTurns: messages.filter((message) => message.role === 'user').length };
  });
} catch (error) {
  record.sessions = { error: String(error?.message ?? error) };
}
const filesWithCredential = [];
const walk = (directory) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (entry.isFile() && statSync(path).size < 50_000_000 && readFileSync(path).toString('latin1').includes(credential))
      filesWithCredential.push(relative(scratch, path));
  }
};
try { walk(scratch); } catch (error) { filesWithCredential.push(`walk failed: ${error.message}`); }
record.credential = { filesUnderScratchContainingIt: filesWithCredential, inTerminalOutput: output.includes(credential) };
if (!process.env.KEEP_SCRATCH) rmSync(scratch, { recursive: true, force: true });
record.durationMs = Date.now() - STARTED;
writeFileSync(join(HERE, 'result-tui.json'), `${JSON.stringify(record, null, 2)}\n`);
writeFileSync(join(HERE, 'tui-output.txt'), redact(plain(output)));
process.stdout.write(`${JSON.stringify({
  turns: record.turns.map((entry) => ({ label: entry.label, matched: entry.matched, durationMs: entry.durationMs, nativePids: entry.nativePids })),
  sessions: record.sessions,
  exit: record.exit,
  nativeAfterExit: record.nativeAfterExit,
  credential: record.credential,
  error: record.error,
}, null, 2)}\n`);
