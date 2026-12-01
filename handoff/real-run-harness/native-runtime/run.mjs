// Authenticated-acceptance harness for the private native-runtime CLI entry .
//
// Starts packages/agent-provider-native-runtime/src/cli-entry.ts from source on `--serve
// --restricted-workspace` with a disposable HOME, product state, TMPDIR and workspace, and drives
// it over the WebSocket transport through four scenarios: (a) a prompt that reads two files in one
// parallel frame and then writes a file from both results, (b) a slash command through a user skill,
// (c) cancellation during a running tool, (d) a crash during a managed turn followed by a restart on
// the same state (refused, then reconciled with /abandon-execution). MODE=simulated also runs (e), a
// runaway model, to show that the harness's own guard bounds the native model requests of one turn
// (a managed turn refuses `--max-turns`, and the provider sets no native turn limit).
//
// Environment:
//   MODE=real|simulated   real: the model service with NATIVE_RUNTIME_TOKEN; simulated: a loopback
//                         model API (simulated-api.mjs) and a synthetic token (any real token is ignored)
//   ROBOTA_REPO           the checkout to run from (its dependencies installed)
//   NATIVE_ROOT           the native runtime install root (install-native-runtime)
//   NATIVE_RUNTIME_TOKEN  real mode only; never printed, logged or written; scrubbed from captured text
//   NATIVE_MODEL          default claude-haiku-5-5
//   MAX_REQUESTS          hard cap on model requests for the whole run, at most 30 (default 30)
//   PRODUCT_HOOK          auto|on|off (default auto: on only while agent-cli pins agent-product < 3.9.0)
//   KEEP_SCRATCH=1        keep the disposable directories for inspection
// Writes result.json and result-<mode>.json next to this script.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync,
  statSync, writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { startSimulatedApi, toolResultsOf } from './simulated-api.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUN_STARTED = Date.now();
const fail = (message) => {
  process.stderr.write(`run.mjs: ${message}\n`);
  process.exit(2);
};

// ---------------------------------------------------------------------------------------------
// Configuration and preflight (everything that could force a second run is checked here)
// ---------------------------------------------------------------------------------------------
const MODE = process.env.MODE;
if (MODE !== 'real' && MODE !== 'simulated') fail('MODE must be "real" or "simulated"');
const REPO = process.env.ROBOTA_REPO;
const NATIVE_ROOT = process.env.NATIVE_ROOT;
if (!REPO || !existsSync(join(REPO, 'packages/agent-provider-native-runtime/src/cli-entry.ts')))
  fail('ROBOTA_REPO must name a checkout that has packages/agent-provider-native-runtime/src/cli-entry.ts');
if (!NATIVE_ROOT || !existsSync(join(NATIVE_ROOT, 'package-lock.json')) || !existsSync(join(NATIVE_ROOT, 'bridge.mjs')))
  fail('NATIVE_ROOT must name an install root created by `pnpm --filter @robota-sdk/agent-provider-native-runtime install-native-runtime -- --root <dir>`');
if (process.platform !== 'darwin') fail('the native runtime sandbox exists only on macOS');
if (Number(process.versions.node.split('.')[0]) < 22) fail('Node 22 or newer is required');

const CREDENTIAL_VARIABLE = 'NATIVE_RUNTIME_TOKEN';
let credential;
if (MODE === 'real') {
  credential = process.env[CREDENTIAL_VARIABLE];
  if (!credential || credential.trim() === '') fail(`MODE=real needs ${CREDENTIAL_VARIABLE} in the environment`);
} else {
  // Shaped like a subscription token so the executable routes it as one; built at run time.
  credential = [['sk', 'ant', 'oat01'].join('-'), randomBytes(24).toString('hex')].join('-');
}
// Nothing this harness starts inherits the value; the CLI receives it in an explicit environment.
delete process.env[CREDENTIAL_VARIABLE];

const MAX_REQUESTS = Math.min(30, Number.parseInt(process.env.MAX_REQUESTS ?? '30', 10) || 30);
// Model requests each turn may make. Every admitted tool frame is one request; the guard aborts a turn
// once its frames reach the budget, before the native runtime asks the model again (a tool that
// settles faster than the abort arrives can let one more request through, so each turn is admitted
// only if budget + 1 still fits under MAX_REQUESTS).
const BUDGET = { parallel: 4, slash: 3, cancel: 2, resume: 2, cap: 3 };
const MODEL = process.env.NATIVE_MODEL ?? 'claude-haiku-5-5';
const TURN_TIMEOUT = MODE === 'real' ? 240_000 : 90_000;
const NODE = process.execPath;

const repoRequire = createRequire(join(REPO, 'packages/agent-cli/package.json'));
let TSX;
let journalModule;
try {
  TSX = dirname(repoRequire.resolve('tsx/package.json'));
  journalModule = repoRequire.resolve('@robota-sdk/agent-session/node');
} catch (error) {
  fail(`the checkout's dependencies are not installed (${error.message}); install the scoped packages first`);
}
const { NodeExecutionJournalStore } = await import(pathToFileURL(journalModule).href);

const cliManifest = JSON.parse(readFileSync(join(REPO, 'packages/agent-cli/package.json'), 'utf8'));
const productPin =
  cliManifest.dependencies?.['@robota-sdk/agent-product'] ??
  cliManifest.devDependencies?.['@robota-sdk/agent-product'] ?? '';
const pinnedVersion = /(\d+)\.(\d+)\.(\d+)/u.exec(productPin);
const pinAdmitsManagedProvider =
  pinnedVersion !== null &&
  (Number(pinnedVersion[1]) > 3 || (Number(pinnedVersion[1]) === 3 && Number(pinnedVersion[2]) >= 9));
const hookSetting = process.env.PRODUCT_HOOK ?? 'auto';
if (!['auto', 'on', 'off'].includes(hookSetting)) fail('PRODUCT_HOOK must be auto, on or off');
const useHook = hookSetting === 'on' || (hookSetting === 'auto' && !pinAdmitsManagedProvider);
// SDK packages to resolve to workspace source for changes no SDK release has carried yet.
const sdkHookPackages = process.env.SDK_HOOK_PACKAGES ?? '';
const sdkHook = sdkHookPackages === ''
  ? []
  : ['--import', `${pathToFileURL(join(HERE, 'workspace-sdk-hook.mjs')).href}?repo=${encodeURIComponent(REPO)}&packages=${encodeURIComponent(sdkHookPackages)}`];

const git = (...args) => execFileSync('/usr/bin/git', ['-C', REPO, ...args], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } }).trim();

// ---------------------------------------------------------------------------------------------
// Disposable directories, workspace, settings and skill
// ---------------------------------------------------------------------------------------------
const scratch = realpathSync(mkdtempSync('/tmp/native-auth-run-'));
const home = join(scratch, 'home');
const state = join(scratch, 'state');
const temporary = join(scratch, 'tmp');
const workspace = join(scratch, 'workspace');
for (const directory of [home, state, temporary, workspace]) mkdirSync(directory, { recursive: true, mode: 0o700 });

const hex = randomBytes(4).toString('hex');
const ALPHA = `ALPHA-${randomBytes(3).toString('hex')}`;
const BETA = `BETA-${randomBytes(3).toString('hex')}`;
const paths = {
  alpha: join(workspace, 'notes', 'alpha.txt'),
  beta: join(workspace, 'notes', 'beta.txt'),
  summary: join(workspace, 'summary.txt'),
};
mkdirSync(join(workspace, 'notes'), { recursive: true });
writeFileSync(paths.alpha, `${ALPHA}\n`);
writeFileSync(paths.beta, `${BETA}\n`);
writeFileSync(join(workspace, 'README.md'), '# Scratch workspace\n\nTwo notes for the native-runtime acceptance run.\n');
const gitEnv = { PATH: '/usr/bin:/bin', HOME: home };
for (const args of [
  ['init', '-q', '-b', 'main'],
  ['add', '.'],
  ['-c', 'user.name=acceptance', '-c', 'user.email=acceptance@localhost', 'commit', '-q', '-m', 'Scratch workspace'],
])
  execFileSync('/usr/bin/git', ['-C', workspace, ...args], { env: gitEnv });

const MARK = {
  parallel: `PARALLEL_${hex}`,
  slash: `SLASH_${hex}`,
  cancel: `CANCEL_${hex}`,
  resume: `RESUME_${hex}`,
  cap: `CAP_${hex}`,
};
const SKILL = 'native-proof';
const ALLOW = ['Read', 'Write', 'Bash(/usr/bin/env)', 'Bash(sleep *)'];

const api = MODE === 'simulated' ? await startSimulatedApi(simulatedScript) : undefined;
writeFileSync(join(state, 'settings.json'), `${JSON.stringify({
  autoCompactThreshold: false,
  // A managed turn cannot wait for a person mid-frame: exactly the tools the scenarios use are allowed.
  permissions: { allow: ALLOW },
  currentProvider: 'native',
  providers: {
    native: {
      type: 'native-runtime',
      model: MODEL,
      apiKey: `$ENV:${CREDENTIAL_VARIABLE}`,
      ...(api ? { baseURL: api.baseURL } : {}),
    },
  },
}, null, 2)}\n`);
const skillDirectory = join(state, 'skills', SKILL);
mkdirSync(skillDirectory, { recursive: true });
writeFileSync(join(skillDirectory, 'SKILL.md'), [
  '---',
  `name: ${SKILL}`,
  'description: Run the managed-turn proof for the native runtime acceptance run.',
  'disable-model-invocation: true',
  '---',
  `[${MARK.slash}] Run the shell command /usr/bin/env with the Bash tool exactly once.`,
  `Then reply with exactly: SLASH_DONE_${hex}`,
  '',
].join('\n'));

// ---------------------------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------------------------
const secrets = [credential];
const redact = (value) => {
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return text;
  for (const secret of secrets) if (secret) text = text.split(secret).join('<redacted>');
  return text.split(scratch).join('<scratch>');
};
const scrubbed = (value) => JSON.parse(redact(JSON.stringify(value ?? null)));
const clip = (text, max = 400) => (typeof text === 'string' && text.length > max ? `${text.slice(0, max)}…(${text.length} chars)` : text);

// ---------------------------------------------------------------------------------------------
// Result record (written in every outcome)
// ---------------------------------------------------------------------------------------------
const record = {
  harness: 'handoff/real-run-harness/native-runtime/run.mjs',
  startedAt: new Date(RUN_STARTED).toISOString(),
  mode: MODE,
  commit: git('rev-parse', 'HEAD'),
  dirty: git('status', '--porcelain').split('\n').filter(Boolean),
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  agentCliProductPin: productPin,
  productResolutionHook: useHook,
  providerMode:
    MODE === 'real'
      ? `native-runtime managed-run provider: pinned native executable in its sandbox, network model-service (loopback + outbound 443), the model service's default endpoint (no baseURL), the owner's subscription token through $ENV:${CREDENTIAL_VARIABLE}`
      : `native-runtime managed-run provider: pinned native executable in its sandbox, network loopback, a simulated model API on 127.0.0.1, a synthetic token through $ENV:${CREDENTIAL_VARIABLE}`,
  model: MODEL,
  limits: { maxRequests: MAX_REQUESTS, perTurnBudgets: BUDGET, enforcement: 'harness guard: abort a turn once its journaled tool frames reach its budget; admit a turn only if budget + 1 fits; --max-turns is refused on managed turns' },
  settings: { allow: ALLOW, skill: SKILL },
  invocations: [],
  scenarios: {},
  requests: { estimatedUpperBound: 0, perTurn: [] },
  usage: { turns: [], totals: { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, costStatuses: [] } },
  cleanup: {},
};

// ---------------------------------------------------------------------------------------------
// Simulated model API script (MODE=simulated only)
// ---------------------------------------------------------------------------------------------
function simulatedScript(body) {
  const text = JSON.stringify(body.messages ?? []);
  const results = toolResultsOf(body);
  const names = (body.tools ?? []).map((tool) => tool.name);
  const tool = (name) => names.find((candidate) => candidate === `mcp__host__${name}`);
  const shell = tool('Bash') ?? tool('Shell');
  const reply = (...blocks) => ({ blocks });
  const call = (id, name, input) => ({ type: 'tool_use', id, name, input });
  const say = (value) => ({ type: 'text', text: value });
  const code = (id, pattern) => pattern.exec(results.get(id)?.text ?? '')?.[0] ?? 'missing';
  if (text.includes(MARK.parallel)) {
    const [a, b, w] = ['a', 'b', 'w'].map((part) => `toolu_parallel_${part}_${hex}`);
    if (!results.has(a))
      return reply(say('Reading both notes.'), call(a, tool('Read'), { filePath: paths.alpha }), call(b, tool('Read'), { filePath: paths.beta }));
    const joined = `${code(a, /ALPHA-[0-9a-f]+/u)}+${code(b, /BETA-[0-9a-f]+/u)}`;
    if (!results.has(w)) return reply(call(w, tool('Write'), { filePath: paths.summary, content: joined }));
    return reply(say(`PARALLEL_DONE ${joined}`));
  }
  if (text.includes(MARK.slash)) {
    const id = `toolu_slash_${hex}`;
    if (!results.has(id)) return reply(call(id, shell, { command: '/usr/bin/env' }));
    return reply(say(`SLASH_DONE_${hex}`));
  }
  if (text.includes(MARK.cancel)) {
    const id = `toolu_cancel_${hex}`;
    if (!results.has(id)) return reply(call(id, shell, { command: 'sleep 30' }));
    return reply(say('CANCEL_DONE'));
  }
  if (text.includes(MARK.resume)) {
    const id = `toolu_resume_${hex}`;
    if (!results.has(id)) return reply(call(id, shell, { command: 'sleep 45' }));
    return reply(say('RESUME_DONE'));
  }
  if (text.includes(MARK.cap)) {
    // A model that never stops calling tools: the harness guard must end the turn.
    return reply(call(`toolu_cap_${results.size + 1}_${hex}`, tool('Read'), { filePath: paths.alpha }));
  }
  return reply(say('Unexpected request.'));
}

// ---------------------------------------------------------------------------------------------
// Processes
// ---------------------------------------------------------------------------------------------
function processTable() {
  const output = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,command='], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
  return output.split('\n').filter(Boolean).map((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    return match ? { pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), command: match[4] } : undefined;
  }).filter(Boolean);
}
function descendants(rootPid) {
  const table = processTable();
  const found = [];
  const queue = [rootPid];
  while (queue.length > 0) {
    const parent = queue.shift();
    for (const row of table) if (row.ppid === parent) { found.push(row); queue.push(row.pid); }
  }
  return found;
}
const describeProcess = (row) => ({ pid: row.pid, pgid: row.pgid, command: clip(redact(row.command), 160) });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const freePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.on('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

/** One served CLI process: the private entry from source, environment built from nothing. */
async function startCli(label, extraArgs = []) {
  const port = await freePort();
  const wsToken = randomBytes(16).toString('hex');
  secrets.push(wsToken);
  const environment = {
    PATH: `${dirname(NODE)}:/usr/bin:/bin`,
    HOME: home,
    TMPDIR: temporary,
    ROBOTA_USER_STATE_DIR: state,
    ROBOTA_WS_TOKEN: wsToken,
    ROBOTA_WS_PORT: String(port),
    ROBOTA_TELEMETRY_ENABLED: '0',
    NO_COLOR: '1',
    LANG: 'en_US.UTF-8',
    [CREDENTIAL_VARIABLE]: credential,
  };
  const hookUrl = `${pathToFileURL(join(HERE, 'workspace-product-hook.mjs')).href}?repo=${encodeURIComponent(REPO)}`;
  const args = [
    '--require', join(TSX, 'dist/cjs/index.cjs'),
    '--import', pathToFileURL(join(TSX, 'dist/esm/index.mjs')).href,
    ...(useHook ? ['--import', hookUrl] : []),
    ...sdkHook,
    '--conditions=product-source',
    join(REPO, 'packages/agent-provider-native-runtime/src/cli-entry.ts'),
    '--native-root', NATIVE_ROOT,
    '--serve', '--restricted-workspace',
    ...extraArgs,
  ];
  // Spawned with an explicit environment (the equivalent of `env -i`), so the token is never an
  // argument visible in the process table.
  const child = spawn(NODE, args, { cwd: workspace, env: environment, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const shown = Object.entries(environment).map(([name, value]) =>
    name === CREDENTIAL_VARIABLE ? `${name}=<redacted>` : name === 'ROBOTA_WS_TOKEN' ? `${name}=<launch-token>` : `${name}=${value}`);
  record.invocations.push({
    label,
    cwd: '<scratch>/workspace',
    command: redact(['/usr/bin/env', '-i', ...shown, NODE, ...args].join(' '))
      .split(REPO).join('<repo>').split(NATIVE_ROOT).join('<native-root>').split(TSX).join('<tsx>'),
  });
  const cli = { label, child, port, wsToken, stdout: '', stderr: '', exit: undefined };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { if (cli.stdout.length < 200_000) cli.stdout += chunk; });
  child.stderr.on('data', (chunk) => { if (cli.stderr.length < 200_000) cli.stderr += chunk; });
  cli.exited = new Promise((resolve) => child.once('exit', (code, signal) => { cli.exit = { code, signal }; resolve(cli.exit); }));
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (cli.exit) throw new Error(`${label} exited before serving: ${JSON.stringify(cli.exit)} ${clip(redact(cli.stderr), 2000)}`);
    const ok = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}?token=${wsToken}`);
      ws.onopen = () => { ws.close(); resolve(true); };
      ws.onerror = () => resolve(false);
    });
    if (ok) return cli;
    if (Date.now() > deadline) throw new Error(`${label} did not serve within 120 s`);
    await pause(400);
  }
}

/** The same entry and profile on a surface without a journal (print mode): exit code and stderr. */
async function probePrintMode() {
  const environment = {
    PATH: `${dirname(NODE)}:/usr/bin:/bin`,
    HOME: home,
    TMPDIR: temporary,
    ROBOTA_USER_STATE_DIR: state,
    ROBOTA_TELEMETRY_ENABLED: '0',
    NO_COLOR: '1',
    LANG: 'en_US.UTF-8',
    [CREDENTIAL_VARIABLE]: credential,
  };
  const hookUrl = `${pathToFileURL(join(HERE, 'workspace-product-hook.mjs')).href}?repo=${encodeURIComponent(REPO)}`;
  const args = [
    '--require', join(TSX, 'dist/cjs/index.cjs'),
    '--import', pathToFileURL(join(TSX, 'dist/esm/index.mjs')).href,
    ...(useHook ? ['--import', hookUrl] : []),
    ...sdkHook,
    '--conditions=product-source',
    join(REPO, 'packages/agent-provider-native-runtime/src/cli-entry.ts'),
    '--native-root', NATIVE_ROOT,
    '--restricted-workspace',
    '-p', `[${MARK.parallel}-print] Use the Read tool to read ${paths.alpha}, then reply with exactly: PRINT_DONE <its code word>`,
  ];
  const child = spawn(NODE, args, { cwd: workspace, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
  const exit = await new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  clearTimeout(timer);
  return {
    exit,
    matches: stdout.includes(`PRINT_DONE ${ALPHA}`),
    stdout: clip(redact(stdout), 1500),
    stderr: clip(redact(stderr), 1500),
    inOutput: stdout.includes(credential) || stderr.includes(credential),
  };
}

async function stopCli(cli) {
  if (cli.exit) return cli.exit;
  try { process.kill(cli.child.pid, 'SIGTERM'); } catch { /* already gone */ }
  const timer = setTimeout(() => { try { process.kill(-cli.child.pid, 'SIGKILL'); } catch { /* gone */ } }, 15_000);
  const exit = await cli.exited;
  clearTimeout(timer);
  return exit;
}

// ---------------------------------------------------------------------------------------------
// WebSocket client
// ---------------------------------------------------------------------------------------------
function summarizeFrame(frame) {
  const out = { t: Date.now() - RUN_STARTED, type: frame.type };
  switch (frame.type) {
    case 'tool_start':
    case 'tool_end':
      Object.assign(out, { tool: frame.state?.toolName, arg: clip(redact(frame.state?.firstArg ?? ''), 120), result: frame.state?.result, executionId: frame.state?.executionId });
      break;
    case 'complete':
    case 'interrupted':
      Object.assign(out, { response: clip(redact(frame.result?.response ?? ''), 300), interrupted: frame.result?.interrupted, usage: frame.result?.usage, tools: frame.result?.toolSummaries?.length });
      break;
    case 'error':
      Object.assign(out, { message: clip(redact(frame.message ?? ''), 600), code: frame.code });
      break;
    case 'command_result':
      Object.assign(out, { name: frame.name, success: frame.success, message: clip(redact(frame.message ?? ''), 600) });
      break;
    case 'session_switched':
      out.sessionId = frame.event?.sessionId;
      break;
    case 'session_change_failed':
      out.detail = clip(redact(frame), 300);
      break;
    case 'session_status':
      Object.assign(out, { sessionId: frame.status?.sessionId, model: frame.status?.model, permissionMode: frame.status?.permissionMode });
      break;
    case 'ask_request':
      Object.assign(out, { id: frame.event?.id, title: clip(frame.event?.request?.title ?? '', 200) });
      break;
    case 'permission_request':
      Object.assign(out, { tool: frame.event?.toolName, args: clip(redact(frame.event?.toolArgs ?? ''), 200) });
      break;
    case 'protocol_error':
      out.message = clip(redact(frame.message ?? ''), 300);
      break;
    default:
      break;
  }
  return out;
}

function connect(cli, initialLog) {
  const ws = new WebSocket(`ws://127.0.0.1:${cli.port}?token=${cli.wsToken}`);
  const frames = [];
  const waiters = [];
  const listeners = [];
  let textDeltas = 0;
  const client = { log: initialLog };
  ws.onmessage = (event) => {
    const frame = JSON.parse(String(event.data));
    frames.push(frame);
    if (process.env.HARNESS_DEBUG) process.stderr.write(`[frame +${Date.now() - RUN_STARTED}] ${frame.type} waiters=${waiters.length} ${clip(redact(JSON.stringify(frame)), 300)}\n`);
    if (frame.type === 'text_delta') textDeltas += 1;
    else if (!['history', 'history_changed', 'context', 'commands', 'executing', 'pending', 'thinking', 'user_message', 'turn_source', 'execution_workspace_event'].includes(frame.type))
      client.log.push(summarizeFrame(frame));
    if (frame.type === 'permission_request') {
      // Pre-allowed tools only: anything that would wait for a person is denied and recorded.
      ws.send(JSON.stringify({ type: 'permission-response', id: frame.event.id, result: false }));
      client.log.push({ t: Date.now() - RUN_STARTED, denied: frame.event?.toolName });
    }
    for (const listener of listeners) listener(frame);
    for (const waiter of [...waiters])
      if (waiter.match(frame)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(frame); }
  };
  const opened = new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const next = (match, budget = TURN_TIMEOUT) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiters.splice(waiters.findIndex((waiter) => waiter.resolve === done), 1);
      reject(new Error(`timed out after ${budget} ms waiting (last frames: ${frames.slice(-8).map((frame) => frame.type).join(', ')})`));
    }, budget);
    const done = (frame) => { clearTimeout(timer); resolve(frame); };
    waiters.push({ match, resolve: done });
  });
  return Object.assign(client, {
    ws, frames, opened, next,
    on: (listener) => listeners.push(listener),
    off: (listener) => { const index = listeners.indexOf(listener); if (index >= 0) listeners.splice(index, 1); },
    send: (frame) => ws.send(JSON.stringify(frame)),
    textDeltas: () => textDeltas,
    close: () => ws.close(),
  });
}

// A refusal before any turn starts arrives as `protocol_error` (an unresolved execution holds input).
const turnEnded = (frame) => ['complete', 'interrupted', 'error', 'protocol_error'].includes(frame.type);

// ---------------------------------------------------------------------------------------------
// Journal
// ---------------------------------------------------------------------------------------------
const sessionsDirectory = join(state, 'sessions');
const journalStore = () => new NodeExecutionJournalStore(sessionsDirectory, { sealing: 'plain' });

async function journalOf(sessionId) {
  const directory = join(sessionsDirectory, 'journals', sessionId);
  if (!existsSync(directory)) return { sessionId, executions: [], unresolved: [] };
  const journal = journalStore().forSession(sessionId);
  const executions = [];
  for (const name of readdirSync(directory).filter((file) => file.endsWith('.jsonl')).sort()) {
    const executionId = Buffer.from(name.slice(0, -'.jsonl'.length), 'hex').toString('utf8');
    let records = [];
    let readError;
    try { records = await journal.read(executionId); } catch (error) { readError = String(error?.message ?? error); }
    let seal;
    try { seal = await journal.sealOf(executionId); } catch (error) { seal = { error: String(error?.message ?? error) }; }
    executions.push({ executionId, seal: seal ?? null, records, ...(readError ? { readError } : {}) });
  }
  let unresolved = [];
  try { unresolved = [...(await journal.unresolved())]; } catch (error) { unresolved = [`error: ${error?.message ?? error}`]; }
  return { sessionId, executions, unresolved };
}

/** Admitted tool frames, counting only executions that did not exist before the turn (`before`). */
const managedFrames = (journal, before = new Set()) => journal.executions
  .filter((execution) => !before.has(execution.executionId))
  .reduce((count, execution) => count + execution.records.filter((entry) => entry.kind === 'managed-frame').length, 0);
const executionIds = (journal) => new Set(journal.executions.map((execution) => execution.executionId));

function deepClip(value, depth = 0) {
  if (typeof value === 'string') return clip(value, 300);
  if (Array.isArray(value)) return value.map((item) => deepClip(item, depth + 1));
  if (value && typeof value === 'object') {
    if (depth > 6) return '…';
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'checkpoint' || key === 'tools' ? '…(omitted)' : deepClip(item, depth + 1)]));
  }
  return value;
}

/** Each record reduced to what proves the order of effects; full records stay in `records`. */
function journalSummary(journal) {
  return {
    sessionId: journal.sessionId,
    unresolved: journal.unresolved,
    executions: journal.executions.map((execution) => ({
      executionId: execution.executionId,
      seal: execution.seal,
      kinds: execution.records.map((entry) => entry.kind),
      frames: execution.records.filter((entry) => entry.kind === 'managed-frame').map((entry) => ({
        id: entry.response?.id,
        calls: (entry.response?.toolCalls ?? []).map((toolCall) => ({ id: toolCall.id, name: toolCall.function?.name, arguments: clip(redact(toolCall.function?.arguments ?? ''), 200) })),
      })),
      records: scrubbed(deepClip(execution.records)),
      ...(execution.readError ? { readError: execution.readError } : {}),
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Request accounting
// ---------------------------------------------------------------------------------------------
// Upper bound per turn: one request per admitted tool frame, plus one for the final reply or the
// request in flight (or the one a late abort let through). A turn refused before the native
// process starts makes none; any other refusal is counted as if it had made one.
const PRE_START_REFUSAL = /continuing an earlier conversation|continuing a native connection|cannot continue an existing conversation|did not finish|Abandon it to continue|EXECUTION_RECOVERY_REQUIRED|requires explicit recovery|no credential is configured|text messages only/iu;
// Since the provider kills the native process at once on abort, no request should follow one; the
// allowance stays as a margin for the request in flight at the abort, and the simulated run measures
// what actually follows (afterAbort.simulatedRequestsAfterAbort).
const POST_ABORT_ALLOWANCE = 2;
let estimatedRequests = 0;
const modelRequests = () => (api ? api.requests.filter((request) => request.method === 'POST' && request.path === '/v1/messages').length : undefined);

function account(turn, journal, end, before = new Set(), { aborted = false, killed = false } = {}) {
  const frames = managedFrames(journal, before);
  const refusedBeforeStart = (end?.type === 'error' || end?.type === 'protocol_error') && frames === 0 && PRE_START_REFUSAL.test(end.message ?? '');
  // A host killed together with its native child (scenario d) has no grace period to charge.
  const interrupted = !killed && (aborted || end?.type === 'interrupted');
  const estimate = refusedBeforeStart ? 0 : frames + 1 + (interrupted ? POST_ABORT_ALLOWANCE : 0);
  estimatedRequests += estimate;
  const entry = { turn, managedFrames: frames, estimate, refusedBeforeStart, interrupted, estimatedTotal: estimatedRequests };
  if (api) entry.simulatedApiTotal = modelRequests();
  record.requests.perTurn.push(entry);
  record.requests.estimatedUpperBound = estimatedRequests;
  return entry;
}

function recordUsage(turn, end) {
  const usage = end?.result?.usage;
  const entry = { turn, frame: end?.type ?? 'none', usage: usage ?? null };
  record.usage.turns.push(entry);
  if (usage) {
    const totals = record.usage.totals;
    totals.promptTokens += usage.promptTokens ?? 0;
    totals.completionTokens += usage.completionTokens ?? 0;
    totals.totalTokens += usage.totalTokens ?? 0;
    if (typeof usage.costUsd === 'number') totals.costUsd += usage.costUsd;
    if (!totals.costStatuses.includes(usage.costStatus)) totals.costStatuses.push(usage.costStatus);
  }
}

/** Refuse to start a turn that could take the run past the cap. */
function admitTurn(label, budget, { mayAbort = false } = {}) {
  if (estimatedRequests + budget + 1 + (mayAbort ? POST_ABORT_ALLOWANCE : 0) > MAX_REQUESTS) {
    record.scenarios[label] = { skipped: `the request cap: ${estimatedRequests} used; a turn with budget ${budget} could exceed ${MAX_REQUESTS}` };
    return false;
  }
  return true;
}

/**
 * Watch a running turn: on every tool start and every 250 ms the session journal is read, and the
 * turn is aborted once its admitted frames reach `budget` (each frame was one model request; the
 * next would exceed the budget) or the run's cap.
 */
function guardTurn(client, sessionId, budget, before) {
  const state = { capAbort: false, reason: undefined, frames: 0 };
  let checking = false;
  const check = async () => {
    if (checking || state.capAbort) return;
    checking = true;
    try {
      state.frames = managedFrames(await journalOf(sessionId), before);
      const reason =
        state.frames >= budget ? `turn budget ${budget}` :
        estimatedRequests + state.frames >= MAX_REQUESTS ? `run cap ${MAX_REQUESTS}` : undefined;
      if (reason) {
        state.capAbort = true;
        state.reason = reason;
        state.abortAtMs = Date.now() - RUN_STARTED;
        client.send({ type: 'abort' });
      }
    } catch { /* a partially written line; read again on the next tick */ } finally {
      checking = false;
    }
  };
  const listener = (frame) => { if (frame.type === 'tool_start') void check(); };
  client.on(listener);
  const timer = setInterval(() => void check(), 250);
  return { state, stop: () => { clearInterval(timer); client.off(listener); } };
}

/** Run one turn on the current session under its request budget. */
async function runTurn(client, sessionId, label, message, hooks = {}) {
  const startedAt = Date.now();
  const before = executionIds(await journalOf(sessionId));
  const guard = guardTurn(client, sessionId, hooks.budget ?? 1, before);
  const listener = (frame) => hooks.onFrame?.(frame);
  client.on(listener);
  let end;
  let error;
  try {
    client.send(message);
    end = await client.next(turnEnded);
  } catch (caught) {
    error = String(caught?.message ?? caught);
  } finally {
    guard.stop();
    client.off(listener);
  }
  const endedAt = Date.now();
  const abortedAtMs = guard.state.abortAtMs ?? hooks.abortedAtMs?.();
  const aborted = abortedAtMs !== undefined;
  // After an abort, how long the native process lives on and (simulated) what it still asks the model.
  let afterAbort;
  if (aborted || end?.type === 'interrupted') {
    afterAbort = await watchNativeAfter(endedAt);
    if (api && aborted) afterAbort.simulatedRequestsAfterAbort = requestsBetween(abortedAtMs, Date.now() - RUN_STARTED);
  }
  // Let the session seal or park the execution before the journal is read.
  await pause(500);
  const journal = await journalOf(sessionId);
  const accounting = account(label, journal, end, before, { aborted });
  recordUsage(label, end);
  const refused = end?.type === 'error' || end?.type === 'protocol_error';
  return {
    sent: scrubbed(message),
    ended: end?.type ?? 'none',
    response: refused ? undefined : clip(redact(end?.result?.response ?? ''), 400),
    error: refused ? clip(redact(end.message), 800) : error,
    ...(afterAbort ? { afterAbort } : {}),
    errorCode: end?.code,
    usage: end?.result?.usage ?? null,
    startedAtMs: startedAt - RUN_STARTED,
    endedAtMs: endedAt - RUN_STARTED,
    durationMs: endedAt - startedAt,
    budget: hooks.budget ?? 1,
    guard: guard.state,
    accounting,
    journal,
  };
}

async function freshSession(client, log) {
  client.log = log;
  const requestId = `fresh_${randomBytes(3).toString('hex')}`;
  client.send({ type: 'new-session', requestId });
  const frame = await client.next((candidate) => candidate.type === 'session_switched' || candidate.type === 'session_change_failed', 8_000).catch(() => undefined);
  if (frame?.type === 'session_switched') {
    log.push({ freshSession: frame.event.sessionId });
    return frame.event.sessionId;
  }
  if (frame?.type === 'session_change_failed') throw new Error(`new-session refused: ${clip(redact(frame), 300)}`);
  // No switch: a new session of an untouched one changes nothing, so the current one must be empty.
  client.send({ type: 'get-messages' });
  const messages = await client.next((candidate) => candidate.type === 'messages', 10_000);
  if ((messages.messages ?? []).length > 0) throw new Error('new-session did not switch and the current session is not empty');
  const status = await statusOf(client);
  log.push({ freshSession: status.sessionId, reusedUntouchedSession: true });
  return status.sessionId;
}

async function statusOf(client) {
  client.send({ type: 'get-status' });
  const frame = await client.next((candidate) => candidate.type === 'session_status', 30_000);
  return frame.status;
}

// Tool results the host journaled, by tool name, to check what host tools saw.
function toolResultTexts(journal) {
  const out = [];
  for (const execution of journal.executions)
    for (const entry of execution.records)
      if (entry.kind === 'tool-result') out.push(JSON.stringify(entry));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------------------------
// The sandbox launcher execs the verified executable, so a running native process shows that path.
const NATIVE_EXECUTABLE_PREFIX = `${realpathSync(NATIVE_ROOT)}/node_modules/@anthropic-ai/claude-agent-sdk-`;
const nativeProcesses = () => processTable().filter((row) => row.command.startsWith(NATIVE_EXECUTABLE_PREFIX) || (row.command.includes('sandbox-exec') && row.command.includes(temporary))).map(describeProcess);
const requestsBetween = (fromMs, toMs) => (api ? api.requests.filter((request) => request.method === 'POST' && request.path === '/v1/messages' && request.at - RUN_STARTED > fromMs && request.at - RUN_STARTED <= toMs).length : undefined);

/** Sample native processes every 100 ms for up to 4 s after a turn ended. */
async function watchNativeAfter(endedAt) {
  let lastSeenMs = null;
  let seenAtEnd = 0;
  for (let index = 0; index < 40; index += 1) {
    const rows = nativeProcesses();
    if (index === 0) seenAtEnd = rows.length;
    if (rows.length > 0) lastSeenMs = Date.now() - endedAt;
    else if (index > 0) break;
    await pause(100);
  }
  return { nativeProcessesAtEnd: seenAtEnd, nativeLastSeenAfterEndMs: lastSeenMs };
}
const brokers = () => processTable().filter((row) => row.command.includes('--internal-root-broker') && row.command.includes(scratch));

async function scenarioParallel(client) {
  const label = 'a-parallel-then-dependent';
  if (!admitTurn(label, BUDGET.parallel)) return;
  const log = [];
  const sessionId = await freshSession(client, log);
  const prompt = [
    `[${MARK.parallel}] Use the Read tool to read these two files in parallel, in one response with two Read calls:`,
    `${paths.alpha} and ${paths.beta}. Each holds one code word.`,
    `After both results arrive, use the Write tool to create ${paths.summary} whose entire content is the two code words joined by a plus sign, the alpha code first.`,
    'Then reply with exactly: PARALLEL_DONE <alpha code>+<beta code>',
  ].join(' ');
  const turn = await runTurn(client, sessionId, label, { type: 'submit', prompt }, { budget: BUDGET.parallel });
  const summary = existsSync(paths.summary) ? readFileSync(paths.summary, 'utf8').trim() : null;
  const records = turn.journal.executions.flatMap((execution) => execution.records);
  const order = records.filter((entry) => ['tool-effect-start', 'tool-result'].includes(entry.kind)).map((entry) => `${entry.kind}:${entry.toolCallId ?? entry.callId ?? '?'}`);
  const frames = journalSummary(turn.journal).executions.flatMap((execution) => execution.frames);
  const nativeAfterFirst = nativeProcesses().map((row) => row.pid);
  // Ordinary follow-ups in the same, successfully completed conversation: one from context only,
  // one that uses a tool again.
  const followUp = await runTurn(client, sessionId, `${label}-follow-up`, { type: 'submit', prompt: `[${MARK.parallel}-follow-up] Without using any tool, which code word did the alpha file hold? Reply with exactly: FOLLOW_UP <alpha code>` });
  const nativeAfterFollowUp = nativeProcesses().map((row) => row.pid);
  const third = await runTurn(client, sessionId, `${label}-third`, { type: 'submit', prompt: `[${MARK.parallel}-third] Use the Read tool to read ${paths.beta} once more, then reply with exactly: THIRD_DONE <beta code> after <the alpha code you saw earlier>` }, { budget: 2 });
  const nativeAfterThird = nativeProcesses().map((row) => row.pid);
  record.scenarios[label] = {
    sessionId,
    followUp: { ...withoutJournal(followUp), matches: (followUp.response ?? '').includes(`FOLLOW_UP ${ALPHA}`) },
    third: { ...withoutJournal(third), matches: (third.response ?? '').includes(`THIRD_DONE ${BETA} after ${ALPHA}`) },
    nativePids: { afterFirst: nativeAfterFirst, afterFollowUp: nativeAfterFollowUp, afterThird: nativeAfterThird },
    ...withoutJournal(turn),
    expected: { summary: `${ALPHA}+${BETA}`, reply: `PARALLEL_DONE ${ALPHA}+${BETA}` },
    summaryFile: summary,
    summaryMatches: summary === `${ALPHA}+${BETA}`,
    replyMatches: (turn.response ?? '').includes(`PARALLEL_DONE ${ALPHA}+${BETA}`),
    firstFrameCalls: frames[0]?.calls.map((call) => call.name) ?? [],
    laterFrameCalls: frames.slice(1).map((frame) => frame.calls.map((call) => call.name)),
    effectOrder: order,
    // The host's schedule for the first frame (both reads), as journaled with its first intent.
    firstFrameBatchPolicy: records.find((entry) => entry.kind === 'tool-intent' && entry.batchPolicy)?.batchPolicy ?? null,
    frames: log,
    journal: journalSummary(turn.journal),
  };
}

async function scenarioSlash(client) {
  const label = 'b-slash-command';
  if (!admitTurn(label, BUDGET.slash)) return;
  const log = [];
  const sessionId = await freshSession(client, log);
  const turn = await runTurn(client, sessionId, label, { type: 'command', name: SKILL, requestId: `slash_${hex}` }, { budget: BUDGET.slash });
  const results = toolResultTexts(turn.journal);
  record.scenarios[label] = {
    sessionId,
    ...withoutJournal(turn),
    replyMatches: (turn.response ?? '').includes(`SLASH_DONE_${hex}`),
    hostToolEnvironment: {
      toolResults: results.length,
      containsCredential: results.some((text) => text.includes(credential)),
      containsCredentialVariable: results.some((text) => text.includes(`${CREDENTIAL_VARIABLE}=`) || text.includes('CLAUDE_CODE_OAUTH_TOKEN=')),
      variableNames: [...new Set(results.flatMap((text) => [...text.matchAll(/(?:^|\\n)([A-Z_][A-Z0-9_]*)=/gu)].map((match) => match[1])))].sort(),
    },
    frames: log,
    journal: journalSummary(turn.journal),
  };
}

async function scenarioCancel(client) {
  const label = 'c-cancellation';
  if (!admitTurn(label, BUDGET.cancel, { mayAbort: true })) return;
  const log = [];
  const sessionId = await freshSession(client, log);
  let abortSentAt;
  let toolStartedAt;
  const prompt = `[${MARK.cancel}] Run the shell command \`sleep 30\` with the Bash tool, then reply with exactly: CANCEL_DONE`;
  const nativeBefore = nativeProcesses().map((row) => row.pid);
  let nativeDuring = [];
  const turn = await runTurn(client, sessionId, label, { type: 'submit', prompt }, {
    budget: BUDGET.cancel,
    abortedAtMs: () => (abortSentAt === undefined ? undefined : abortSentAt - RUN_STARTED),
    onFrame: (frame) => {
      if (frame.type === 'tool_start' && /^(Bash|Shell)$/u.test(frame.state?.toolName ?? '') && toolStartedAt === undefined) {
        toolStartedAt = Date.now();
        nativeDuring = nativeProcesses().map((row) => row.pid);
        setTimeout(() => { abortSentAt = Date.now(); client.send({ type: 'abort' }); }, 1500);
      }
    },
  });
  // The same session afterwards: refused before any native process starts (no model request).
  const nativeAfter = nativeProcesses().map((row) => row.pid);
  const cancelledTurnPids = nativeDuring.filter((pid) => !nativeBefore.includes(pid));
  const probe = await runTurn(client, sessionId, `${label}-same-session-probe`, { type: 'submit', prompt: `[${MARK.cancel}-probe] Reply with OK.` });
  record.scenarios[label] = {
    sessionId,
    ...withoutJournal(turn),
    toolStartedAtMs: toolStartedAt ? toolStartedAt - RUN_STARTED : null,
    abortSentAtMs: abortSentAt ? abortSentAt - RUN_STARTED : null,
    endedAfterAbortMs: abortSentAt ? turn.endedAtMs - (abortSentAt - RUN_STARTED) : null,
    sameSessionProbe: withoutJournal(probe),
    nativePids: { before: nativeBefore, during: nativeDuring, afterTurn: nativeAfter, cancelledTurn: cancelledTurnPids, cancelledTurnSurvivors: cancelledTurnPids.filter((pid) => nativeAfter.includes(pid)) },
    frames: log,
    journal: journalSummary(await journalOf(sessionId)),
  };
}

function withoutJournal(turn) {
  const { journal, ...rest } = turn;
  return rest;
}

async function scenarioResume(first) {
  const label = 'd-resume-after-interruption';
  if (!admitTurn(label, BUDGET.resume)) return { cli: first.cli, client: first.client };
  const log = [];
  const { client } = first;
  const sessionId = await freshSession(client, log);
  const prompt = `[${MARK.resume}] Run the shell command \`sleep 45\` with the Bash tool, then reply with exactly: RESUME_DONE`;
  let killed;
  const killPlan = new Promise((resolve) => {
    client.on(async (frame) => {
      if (killed !== undefined || frame.type !== 'tool_start' || !/^(Bash|Shell)$/u.test(frame.state?.toolName ?? '')) return;
      killed = null;
      // Wait until the journal holds the effect start of the admitted call, then crash the host.
      const deadline = Date.now() + 10_000;
      let journal = await journalOf(sessionId);
      while (Date.now() < deadline && !journal.executions.some((execution) => execution.records.some((entry) => entry.kind === 'tool-effect-start'))) {
        await pause(100);
        journal = await journalOf(sessionId);
      }
      const tree = descendants(first.cli.child.pid);
      const kinds = journal.executions.flatMap((execution) => execution.records.map((entry) => entry.kind));
      try { process.kill(-first.cli.child.pid, 'SIGKILL'); } catch { /* gone */ }
      killed = { atMs: Date.now() - RUN_STARTED, journalKindsAtKill: kinds, processTreeAtKill: tree.map(describeProcess) };
      resolve();
    });
  });
  const guard = guardTurn(client, sessionId, BUDGET.resume);
  client.send({ type: 'submit', prompt });
  // The planned crash, or the turn ending first (then the host is stopped all the same).
  const endedFirst = client.next(turnEnded).then((frame) => summarizeFrame(frame)).catch((error) => ({ error: String(error?.message ?? error) }));
  const outcome = await Promise.race([killPlan.then(() => 'crashed'), endedFirst]);
  guard.stop();
  const crashed = outcome === 'crashed';
  if (!crashed) {
    killed = { notCrashed: outcome };
    try { process.kill(-first.cli.child.pid, 'SIGKILL'); } catch { /* gone */ }
  }
  await first.cli.exited;
  await pause(1000);
  const survivors = (killed?.processTreeAtKill ?? []).filter((row) => alive(row.pid));
  const nativeAfterKill = nativeProcesses();
  for (const row of survivors) try { process.kill(row.pid, 'SIGKILL'); } catch { /* gone */ }
  const journalAfterCrash = await journalOf(sessionId);
  const crashAccounting = account(`${label}-crashed-turn`, journalAfterCrash, undefined, new Set(), { killed: crashed });
  recordUsage(`${label}-crashed-turn`, undefined);

  // Restart on the same HOME, product state and workspace, resuming the interrupted session.
  const cli = await startCli('restart-after-crash', ['--resume', sessionId]);
  const restartLog = [];
  const second = connect(cli, restartLog);
  await second.opened;
  await second.next((frame) => frame.type === 'messages', 60_000).catch(() => undefined);
  let status = await statusOf(second);
  let switched;
  if (status.sessionId !== sessionId) {
    second.send({ type: 'switch-session', sessionId, requestId: `switch_${hex}` });
    const frame = await second.next((candidate) => candidate.type === 'session_switched' || candidate.type === 'session_change_failed', 30_000);
    switched = summarizeFrame(frame);
    status = await statusOf(second);
  }
  const refusal = await runTurn(second, sessionId, `${label}-input-after-restart`, { type: 'submit', prompt: `[${MARK.resume}-after-restart] Reply with OK.` });
  // Reconcile: the person abandons the unresolved execution (the command asks for confirmation).
  const abandonLog = [];
  const answer = (frame) => {
    if (frame.type === 'ask_request') {
      abandonLog.push({ answered: frame.event?.id, title: clip(frame.event?.request?.title ?? '', 200) });
      second.send({ type: 'ask-response', id: frame.event.id, response: { type: 'answer', values: ['yes'] } });
    }
  };
  second.on(answer);
  second.send({ type: 'command', name: 'abandon-execution', requestId: `abandon_${hex}` });
  const abandoned = await second.next((frame) => frame.type === 'command_result' && frame.name === 'abandon-execution', 60_000)
    .then((frame) => summarizeFrame(frame)).catch((error) => ({ error: String(error?.message ?? error) }));
  second.off(answer);
  await pause(500);
  const journalAfterAbandon = await journalOf(sessionId);
  const afterAbandon = await runTurn(second, sessionId, `${label}-input-after-abandon`, { type: 'submit', prompt: `[${MARK.resume}-after-abandon] Reply with OK.` });
  record.scenarios[label] = {
    sessionId,
    prompt: redact(prompt),
    crashed,
    kill: killed ?? null,
    survivorsAfterKill: survivors,
    nativeProcessesOneSecondAfterKill: nativeAfterKill,
    crashAccounting,
    journalAfterCrash: journalSummary(journalAfterCrash),
    restart: {
      resumedSessionId: status.sessionId,
      resumedTheInterruptedSession: status.sessionId === sessionId,
      ...(switched ? { switchSession: switched } : {}),
    },
    inputAfterRestart: withoutJournal(refusal),
    abandon: { ...abandoned, prompts: abandonLog },
    journalAfterAbandon: journalSummary(journalAfterAbandon),
    inputAfterAbandon: withoutJournal(afterAbandon),
    frames: { beforeCrash: log, afterRestart: restartLog },
  };
  return { cli, client: second };
}

async function scenarioCap(client) {
  const label = 'e-request-cap-probe';
  if (!admitTurn(label, BUDGET.cap, { mayAbort: true })) return;
  const log = [];
  const sessionId = await freshSession(client, log);
  const before = modelRequests();
  const turn = await runTurn(client, sessionId, label, { type: 'submit', prompt: `[${MARK.cap}] Keep reading ${paths.alpha} forever.` }, { budget: BUDGET.cap });
  record.scenarios[label] = {
    sessionId,
    ...withoutJournal(turn),
    simulatedRequestsThisTurn: modelRequests() - before,
    budget: BUDGET.cap,
    heldToBudget: modelRequests() - before <= BUDGET.cap,
    heldToBudgetPlusOne: modelRequests() - before <= BUDGET.cap + 1,

    frames: log,
    journal: journalSummary(turn.journal),
  };
}

// ---------------------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------------------
let current;
const clis = [];
try {
  const cli = await startCli('serve');
  clis.push(cli);
  const sessionLog = [];
  const client = connect(cli, sessionLog);
  await client.opened;
  await client.next((frame) => frame.type === 'messages', 60_000).catch(() => undefined);
  record.initialStatus = scrubbed(await statusOf(client).then((status) => ({ sessionId: status.sessionId, model: status.model, permissionMode: status.permissionMode })));
  current = { cli, client };

  await scenarioParallel(client);
  await scenarioSlash(client);
  await scenarioCancel(client);
  if (MODE === 'simulated') await scenarioCap(client);
  client.send({ type: 'get-usage-report' });
  record.usageReport = await client.next((frame) => frame.type === 'usage_report', 30_000)
    .then((frame) => scrubbed(deepClip(frame.report))).catch((error) => ({ error: String(error?.message ?? error) }));
  const resumed = await scenarioResume(current);
  current = resumed;
  if (resumed.cli !== cli) clis.push(resumed.cli);
  record.sessionLog = sessionLog;
  record.printModeProbe = await probePrintMode();
} catch (error) {
  record.error = clip(redact(String(error?.stack ?? error)), 4000);
} finally {
  for (const cli of clis) {
    const exit = await stopCli(cli);
    record.cleanup[`exit:${cli.label}`] = exit;
  }
  // Task-owned leftovers: native processes, tool children and the workspace-root broker.
  const leftovers = [...nativeProcesses(), ...brokers().map(describeProcess)];
  for (const row of leftovers) try { process.kill(row.pid, 'SIGTERM'); } catch { /* gone */ }
  await pause(500);
  record.cleanup.leftoverProcesses = leftovers;
  record.cleanup.brokersAfterStop = brokers().map(describeProcess);
  if (api) await api.close();
}

// What the simulated model service received (MODE=simulated).
if (api) {
  const posts = api.requests.filter((request) => request.method === 'POST' && request.path === '/v1/messages');
  record.simulatedApi = {
    totalRequests: api.requests.length,
    modelRequests: posts.length,
    modelLoopRequests: posts.filter((request) => request.modelLoop).length,
    auxiliaryRequests: posts.filter((request) => !request.modelLoop).length,
    otherPaths: [...new Set(api.requests.filter((request) => request.path !== '/v1/messages').map((request) => `${request.method} ${request.path}`))],
    everyRequestCarriedTheToken: posts.every((request) => request.authorization === `Bearer ${credential}`),
    anyApiKeyHeader: posts.some((request) => request.apiKeyHeader),
    models: [...new Set(posts.map((request) => request.model))],
    offeredTools: posts[0]?.toolNames ?? [],
    capHeld: posts.length <= MAX_REQUESTS,
    estimateCoversActual: estimatedRequests >= posts.length,
    perRequest: posts.map((request) => ({ atMs: request.at - RUN_STARTED, model: request.model, tools: request.toolNames.length, reply: request.reply })),
  };
}

// The credential must not be in any file under the disposable directories, or in captured output.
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
record.credential = {
  variable: CREDENTIAL_VARIABLE,
  nativeVariable: 'CLAUDE_CODE_OAUTH_TOKEN (set only in the sandboxed native child by the provider)',
  filesUnderScratchContainingIt: filesWithCredential,
  inCliStdoutOrStderr: clis.some((cli) => cli.stdout.includes(credential) || cli.stderr.includes(credential)),
};
record.output = Object.fromEntries(clis.map((cli) => [cli.label, { stdout: clip(redact(cli.stdout), 6000), stderr: clip(redact(cli.stderr), 12000) }]));
record.usage.estimatedListPriceUsd =
  MODEL === 'claude-haiku-5-5'
    ? Number((record.usage.totals.promptTokens * 0.125e-6 + record.usage.totals.completionTokens * 0.5e-6).toFixed(6))
    : null;
record.usage.note = 'Completed turns only (interrupted and crashed turns lose their in-memory usage). The list-price estimate prices every prompt token at 1.25 x $0.10/MTok (cache writes, an upper bound) and output at $0.50/MTok; a subscription is not billed per token.';
record.requests.cap = MAX_REQUESTS;
record.requests.capHeld = estimatedRequests <= MAX_REQUESTS;
if (!process.env.KEEP_SCRATCH) {
  rmSync(scratch, { recursive: true, force: true });
  record.cleanup.scratchRemoved = !existsSync(scratch);
} else record.cleanup.scratchKept = scratch;
record.finishedAt = new Date().toISOString();
record.durationMs = Date.now() - RUN_STARTED;

const text = `${redact(JSON.stringify(record, null, 2))}\n`;
if (text.includes(credential)) fail('refusing to write a result that contains the credential');
writeFileSync(join(HERE, 'result.json'), text);
copyFileSync(join(HERE, 'result.json'), join(HERE, `result-${MODE}.json`));
const outcome = (label) => {
  const scenario = record.scenarios[label];
  if (!scenario) return 'not run';
  if (scenario.skipped) return `skipped (${scenario.skipped})`;
  return scenario.ended ?? (scenario.crashed ? 'crashed as planned' : 'see result');
};
process.stdout.write(`${JSON.stringify({
  mode: MODE,
  error: record.error ? clip(record.error, 400) : undefined,
  scenarios: Object.fromEntries(Object.keys(record.scenarios).map((label) => [label, outcome(label)])),
  requests: { estimatedUpperBound: estimatedRequests, simulatedActual: record.simulatedApi?.modelRequests, cap: MAX_REQUESTS },
  usage: record.usage.totals,
  result: join(HERE, 'result.json'),
}, null, 2)}\n`);
