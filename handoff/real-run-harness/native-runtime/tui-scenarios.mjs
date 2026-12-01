// Daily-use scenarios for the private native-runtime CLI entry, driven through the real TUI (and
// print mode) in pseudo-terminals. Each scenario runs in its own disposable HOME, state and
// workspace, and records what the person would see at each step.
//
// Environment:
//   ROBOTA_REPO, NATIVE_ROOT, NATIVE_RUNTIME_TOKEN (never printed, logged or written; scrubbed)
//   SCENARIOS            comma list (default: all)
//   NATIVE_MODEL         default claude-haiku-5-5
//   SDK_HOOK_PACKAGES    default agent-framework,agent-ui-terminal; "none" for no hook
// Writes result-scenarios.json and scenario-<name>.txt next to this script.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const fail = (message) => {
  process.stderr.write(`tui-scenarios.mjs: ${message}\n`);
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
const NODE = process.execPath;
const repoRequire = createRequire(join(REPO, 'packages/agent-cli/package.json'));
const TSX = dirname(repoRequire.resolve('tsx/package.json'));
const { spawn: spawnPty } = repoRequire('@homebridge/node-pty-prebuilt-multiarch');

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[()][B0]|[\x00-\x08\x0b-\x1f]/g;
const plain = (text) => text.replace(ANSI, '');
const squeezed = (text) => plain(text).replace(/\s+/g, '');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Only what the assistant said counts: the prompt echo and the composer contain the marker too. */
const replied = (raw, marker) => squeezed(plain(raw).split('Robota:').slice(1).join(' ')).includes(marker.replace(/\s+/g, ''));
const nativePids = () =>
  execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n').map((line) => /^\s*(\d+)\s+(.*)$/u.exec(line)).filter(Boolean)
    .filter((match) => match[2].startsWith(NATIVE_ROOT) && match[2].includes('/claude '))
    .map((match) => Number(match[1]));

const hook = hookPackages === 'none'
  ? []
  : ['--import', `${pathToFileURL(join(HERE, 'workspace-sdk-hook.mjs')).href}?repo=${encodeURIComponent(REPO)}&packages=${encodeURIComponent(hookPackages)}`];
const baseArgs = [
  '--require', join(TSX, 'dist/cjs/index.cjs'),
  '--import', pathToFileURL(join(TSX, 'dist/esm/index.mjs')).href,
  ...hook,
  '--conditions=product-source',
  join(REPO, 'packages/agent-provider-native-runtime/src/cli-entry.ts'),
  '--native-root', NATIVE_ROOT,
  '--restricted-workspace',
];

function makeContext(name, settings = {}) {
  const scratch = realpathSync(mkdtempSync(`/tmp/native-scn-${name}-`));
  const dirs = { home: join(scratch, 'home'), state: join(scratch, 'state'), tmp: join(scratch, 'tmp'), workspace: join(scratch, 'workspace') };
  for (const directory of Object.values(dirs)) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const codes = { ALPHA: `ALPHA-${randomBytes(3).toString('hex')}`, BETA: `BETA-${randomBytes(3).toString('hex')}`, GAMMA: `GAMMA-${randomBytes(3).toString('hex')}` };
  mkdirSync(join(dirs.workspace, 'notes'));
  writeFileSync(join(dirs.workspace, 'notes', 'alpha.txt'), `${codes.ALPHA}\n`);
  writeFileSync(join(dirs.workspace, 'notes', 'beta.txt'), `${codes.BETA}\n`);
  const gitEnv = { PATH: '/usr/bin:/bin', HOME: dirs.home };
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=acceptance', '-c', 'user.email=acceptance@localhost', 'commit', '-q', '-m', 'Scratch workspace']])
    execFileSync('/usr/bin/git', ['-C', dirs.workspace, ...args], { env: gitEnv });
  writeFileSync(join(dirs.state, 'settings.json'), `${JSON.stringify({
    permissions: { allow: ['Read'] },
    currentProvider: 'native',
    providers: { native: { type: 'native-runtime', model: MODEL, apiKey: `$ENV:${CREDENTIAL_VARIABLE}` } },
    ...settings,
  }, null, 2)}\n`);
  const environment = {
    PATH: `${dirname(NODE)}:/usr/bin:/bin`,
    HOME: dirs.home,
    TMPDIR: dirs.tmp,
    ROBOTA_USER_STATE_DIR: dirs.state,
    ROBOTA_TELEMETRY_ENABLED: '0',
    TERM: 'xterm-256color',
    LANG: 'en_US.UTF-8',
    [CREDENTIAL_VARIABLE]: credential,
  };
  const redact = (value) => {
    let text = typeof value === 'string' ? value : JSON.stringify(value);
    text = text.split(credential).join('<redacted>');
    return text.split(scratch).join('<scratch>');
  };
  return { name, scratch, ...dirs, codes, environment, redact, steps: [], transcript: '' };
}

/** One TUI process in a pseudo-terminal. */
async function startTui(ctx, extraArgs = []) {
  const pty = spawnPty(NODE, [...baseArgs, ...extraArgs], { name: 'xterm-256color', cols: 160, rows: 50, cwd: ctx.workspace, env: ctx.environment });
  const tui = { output: '', exited: undefined };
  pty.onData((chunk) => { tui.output += chunk; });
  tui.exitedPromise = new Promise((resolve) => pty.onExit((event) => { tui.exited = event; resolve(event); }));
  tui.write = (text) => pty.write(text);
  tui.kill = () => pty.kill('SIGKILL');
  tui.waitFor = async (predicate, timeout, label) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      if (tui.exited) throw new Error(`the TUI exited while waiting for ${label}: ${JSON.stringify(tui.exited)}`);
      await pause(250);
    }
    throw new Error(`timed out waiting for ${label}`);
  };
  await tui.waitFor(() => plain(tui.output).length > 200, 120_000, 'the TUI to draw');
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && !plain(tui.output).includes('Type a message')) {
    if (/Choose \[\d-\d\][^\n]*:\s*$/u.test(plain(tui.output).trimEnd() + ' ')) { pty.write('\r'); await pause(1500); }
    await pause(500);
  }
  await tui.waitFor(() => plain(tui.output).includes('Type a message'), 60_000, 'the prompt input');
  await pause(2000);
  return tui;
}

async function typeLine(tui, text) {
  for (const key of text) { tui.write(key); await pause(12); }
  await pause(300);
  tui.write('\r');
}

const APPROVAL = /Allow once|\[y\]/u;
// The TUI marks a failed turn with this glyph; prompt text never contains it.
const FAILURE = /✖/u;

/**
 * Send a prompt and wait for its marker, a failure line, or an approval prompt (answered with
 * `answer` when given). Records what the screen showed.
 */
async function step(ctx, tui, label, prompt, { marker, answer, answerDelayMs = 900, timeout = 180_000, settleMs = 2500 } = {}) {
  const from = tui.output.length;
  const startedAt = Date.now();
  if (prompt !== undefined) await typeLine(tui, prompt);
  let outcome = 'timeout';
  let answered = 0;
  // Approval prompts are looked for only in output drawn after the last answer, so a prompt still in
  // the scrollback is never answered twice (the key would land in the composer).
  let approvalFrom = from;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const screen = plain(tui.output.slice(from));
    const fresh = plain(tui.output.slice(approvalFrom));
    if (marker && replied(tui.output.slice(from), marker)) { outcome = 'marker'; break; }
    if (APPROVAL.test(fresh) && answer !== undefined && answered < 3) {
      await pause(answerDelayMs);
      tui.write(answer);
      answered += 1;
      await pause(2500);
      approvalFrom = tui.output.length;
      continue;
    }
    if (APPROVAL.test(fresh) && answer === undefined) { outcome = 'approval-shown'; break; }
    if (!marker && Date.now() - startedAt > 8000 && FAILURE.test(screen)) { outcome = 'failure-text'; await pause(settleMs); break; }
    if (marker && FAILURE.test(screen) && Date.now() - startedAt > 4000) {
      // A failure line may be a refusal; give the turn a moment to settle, then stop waiting.
      await pause(settleMs);
      if (!replied(tui.output.slice(from), marker)) { outcome = 'failure-text'; break; }
    }
    if (tui.exited) { outcome = 'exited'; break; }
    await pause(300);
  }
  await pause(1200);
  const entry = {
    label,
    prompt: prompt === undefined ? undefined : ctx.redact(prompt),
    marker,
    outcome,
    approvalsAnswered: answered,
    durationMs: Date.now() - startedAt,
    nativePids: nativePids(),
    screen: ctx.redact(plain(tui.output.slice(from)).replace(/[ \t]+\n/g, '\n')).slice(-2500),
  };
  ctx.steps.push(entry);
  process.stdout.write(`  [${ctx.name}] ${label}: ${outcome} (${entry.durationMs} ms, native ${JSON.stringify(entry.nativePids)})\n`);
  return entry;
}

async function stopTui(ctx, tui) {
  if (!tui.exited) {
    tui.write('\x03'); await pause(800); tui.write('\x03');
    await Promise.race([tui.exitedPromise, pause(15_000)]);
    if (!tui.exited) tui.kill();
  }
  await pause(1500);
  ctx.transcript += ctx.redact(plain(tui.output));
  return { exit: tui.exited ?? null, nativeAfterExit: nativePids() };
}

function runPrint(ctx, args, timeout = 240_000) {
  return new Promise((resolve) => {
    const child = spawn(NODE, [...baseArgs, ...args], { cwd: ctx.workspace, env: ctx.environment, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout: ctx.redact(stdout).slice(-2500), stderr: ctx.redact(stderr).slice(-2500), nativeAfter: nativePids() });
    });
  });
}

/** `/clear` asks for confirmation; Enter takes the highlighted Yes. */
async function clearConversation(ctx, tui) {
  const from = tui.output.length;
  await typeLine(tui, '/clear');
  await tui.waitFor(() => plain(tui.output.slice(from)).includes('Clear conversation history?'), 15_000, 'the clear confirmation');
  await pause(800);
  tui.write('\r');
  await pause(2500);
  ctx.steps.push({ label: 'clear', screen: ctx.redact(plain(tui.output.slice(from))).slice(-1200) });
  process.stdout.write(`  [${ctx.name}] clear: confirmed\n`);
}

const scenarios = {
  /** Default permissions: a write needs the person's approval mid-turn. */
  async approval(ctx) {
    const tui = await startTui(ctx);
    const { ALPHA, GAMMA } = ctx.codes;
    await step(ctx, tui, 'read', 'Use the Read tool to read notes/alpha.txt, then reply with exactly: SC_ONE <its code word>', { marker: `SC_ONE ${ALPHA}` });
    await step(ctx, tui, 'write-approved', `Use the Write tool to create notes/gamma.txt containing exactly ${GAMMA}. Then reply with exactly: SC_WROTE`, { marker: 'SC_WROTE', answer: 'y' });
    ctx.result.gammaWritten = existsSync(join(ctx.workspace, 'notes/gamma.txt')) ? readFileSync(join(ctx.workspace, 'notes/gamma.txt'), 'utf8').trim() === GAMMA : false;
    await step(ctx, tui, 'after-approval', 'Reply with exactly: SC_AFTER <the alpha code word from before>', { marker: `SC_AFTER ${ALPHA}` });
    await step(ctx, tui, 'bash-denied', 'Use the Bash tool to run: echo bash-check. Then reply with exactly: SC_BASH <what it printed, or DENIED if it was refused>', { marker: 'SC_BASH', answer: 'n' });
    await step(ctx, tui, 'after-denial', 'Reply with exactly: SC_AFTER2 <the alpha code word from before>', { marker: `SC_AFTER2 ${ALPHA}` });
    Object.assign(ctx.result, await stopTui(ctx, tui));
  },
  /** Approvals answered late, and "allow for this session" remembered for the next call. */
  async approvalMore(ctx) {
    const tui = await startTui(ctx);
    const { ALPHA, GAMMA } = ctx.codes;
    await step(ctx, tui, 'read', 'Use the Read tool to read notes/alpha.txt, then reply with exactly: SC_ONE <its code word>', { marker: `SC_ONE ${ALPHA}` });
    await step(ctx, tui, 'write-late-approval', `Use the Write tool to create notes/gamma.txt containing exactly ${GAMMA}. Then reply with exactly: SC_WROTE`, { marker: 'SC_WROTE', answer: 'y', answerDelayMs: 45_000, timeout: 240_000 });
    ctx.result.gammaWritten = existsSync(join(ctx.workspace, 'notes/gamma.txt')) ? readFileSync(join(ctx.workspace, 'notes/gamma.txt'), 'utf8').trim() === GAMMA : false;
    await step(ctx, tui, 'write-allow-session', 'Use the Write tool to create notes/delta.txt containing exactly DELTA. Then reply with exactly: SC_DELTA', { marker: 'SC_DELTA', answer: 's' });
    await step(ctx, tui, 'write-remembered', 'Use the Write tool to create notes/epsilon.txt containing exactly EPSILON. Then reply with exactly: SC_EPSILON', { marker: 'SC_EPSILON' });
    ctx.result.files = ['delta', 'epsilon'].map((name) => existsSync(join(ctx.workspace, `notes/${name}.txt`)));
    await step(ctx, tui, 'recall', 'Reply with exactly: SC_AFTER <the alpha code word from before>', { marker: `SC_AFTER ${ALPHA}` });
    Object.assign(ctx.result, await stopTui(ctx, tui));
  },
  /** Cancel a reply while it is written, then keep the same conversation. */
  async cancel(ctx) {
    const tui = await startTui(ctx);
    const { ALPHA } = ctx.codes;
    await step(ctx, tui, 'read', 'Use the Read tool to read notes/alpha.txt, then reply with exactly: SC_ONE <its code word>', { marker: `SC_ONE ${ALPHA}` });
    const pidBefore = nativePids();
    const from = tui.output.length;
    await typeLine(tui, 'Write a 600-word story about a lighthouse keeper. Do not use any tools.');
    await pause(Number(process.env.CANCEL_AFTER_MS ?? 5000));
    tui.write('\x1b');
    await pause(4000);
    const pidAfterCancel = nativePids();
    ctx.result.cancelShown = { interrupting: /Interrupting/u.test(plain(tui.output.slice(from))), failure: FAILURE.test(plain(tui.output.slice(from))) };
    ctx.steps.push({ label: 'cancelled', nativeBefore: pidBefore, nativeAfter: pidAfterCancel, screen: ctx.redact(plain(tui.output.slice(from))).slice(-1500) });
    process.stdout.write(`  [cancel] cancelled: native before ${JSON.stringify(pidBefore)} after ${JSON.stringify(pidAfterCancel)}\n`);
    await step(ctx, tui, 'after-cancel', 'Reply with exactly: SC_AFTER <the alpha code word from before>', { marker: `SC_AFTER ${ALPHA}`, timeout: 120_000 });
    await step(ctx, tui, 'topic', 'What was the story I asked for about, the one I stopped? Reply with exactly: SC_TOPIC <one lowercase word for the job of its main character>', { marker: 'SC_TOPIC', timeout: 120_000 });
    ctx.result.topicMentionsLighthouse = /SC_TOPIC\s*\S*(lighthouse|keeper)/iu.test(plain(tui.output).split('Robota:').slice(-1)[0] ?? '');
    await step(ctx, tui, 'tool-after-cancel', 'Use the Read tool to read notes/alpha.txt again, then reply with exactly: SC_REREAD <its code word>', { marker: `SC_REREAD ${ALPHA}` });
    ctx.result.samePid = JSON.stringify(pidBefore) === JSON.stringify(nativePids()) && pidBefore.length === 1;
    Object.assign(ctx.result, await stopTui(ctx, tui));
  },
  /** Cancel while an approved tool runs, then keep the same conversation. */
  async cancelTool(ctx) {
    const tui = await startTui(ctx);
    const { ALPHA } = ctx.codes;
    await step(ctx, tui, 'read', 'Use the Read tool to read notes/alpha.txt, then reply with exactly: SC_ONE <its code word>', { marker: `SC_ONE ${ALPHA}` });
    const pidBefore = nativePids();
    const from = tui.output.length;
    await typeLine(tui, 'Use the Bash tool to run exactly: sleep 25; echo slept > notes/slept.txt. Then reply with exactly: SC_SLEPT');
    await tui.waitFor(() => APPROVAL.test(plain(tui.output.slice(from))), 120_000, 'the Bash approval');
    await pause(900);
    tui.write('y');
    await pause(7000);
    tui.write('\x1b');
    await pause(5000);
    const pidAfterCancel = nativePids();
    ctx.result.cancelShown = { interrupting: /Interrupting/u.test(plain(tui.output.slice(from))), failure: FAILURE.test(plain(tui.output.slice(from))) };
    ctx.steps.push({ label: 'cancelled-during-tool', nativeBefore: pidBefore, nativeAfter: pidAfterCancel, screen: ctx.redact(plain(tui.output.slice(from))).slice(-1800) });
    process.stdout.write(`  [cancelTool] cancelled: native before ${JSON.stringify(pidBefore)} after ${JSON.stringify(pidAfterCancel)}\n`);
    await pause(22_000);
    ctx.result.sleptFileAfterCancel = existsSync(join(ctx.workspace, 'notes/slept.txt'));
    await step(ctx, tui, 'after-cancel', 'Reply with exactly: SC_AFTER <the alpha code word from before>', { marker: `SC_AFTER ${ALPHA}`, timeout: 120_000 });
    await step(ctx, tui, 'bash-after-cancel', 'Use the Bash tool to run exactly: echo after-cancel-ok. Then reply with exactly: SC_BASH_OK <what it printed>', { marker: 'SC_BASH_OK after-cancel-ok', answer: 'y' });
    ctx.result.samePid = JSON.stringify(pidBefore) === JSON.stringify(nativePids()) && pidBefore.length === 1;
    Object.assign(ctx.result, await stopTui(ctx, tui));
  },
  /** Leave the CLI and come back to the same conversation. */
  async resume(ctx) {
    const { ALPHA } = ctx.codes;
    let tui = await startTui(ctx);
    await step(ctx, tui, 'read', 'Use the Read tool to read notes/alpha.txt, then reply with exactly: SC_ONE <its code word>', { marker: `SC_ONE ${ALPHA}` });
    ctx.result.firstExit = await stopTui(ctx, tui);
    tui = await startTui(ctx, ['--continue']);
    await step(ctx, tui, 'continued', 'Reply with exactly: SC_RESUMED <the alpha code word from before>', { marker: `SC_RESUMED ${ALPHA}`, timeout: 120_000 });
    await clearConversation(ctx, tui);
    await step(ctx, tui, 'after-clear', 'Reply with exactly: SC_FRESH_OK', { marker: 'SC_FRESH_OK' });
    Object.assign(ctx.result, await stopTui(ctx, tui));
  },
  /** Edits accepted by the permission mode: no approval is asked. */
  async acceptEdits(ctx) {
    const tui = await startTui(ctx, ['--permission-mode', 'acceptEdits']);
    const { ALPHA, GAMMA } = ctx.codes;
    await step(ctx, tui, 'read', 'Use the Read tool to read notes/alpha.txt, then reply with exactly: SC_ONE <its code word>', { marker: `SC_ONE ${ALPHA}` });
    await step(ctx, tui, 'write', `Use the Write tool to create notes/gamma.txt containing exactly ${GAMMA}. Then reply with exactly: SC_WROTE`, { marker: 'SC_WROTE' });
    ctx.result.gammaWritten = existsSync(join(ctx.workspace, 'notes/gamma.txt')) ? readFileSync(join(ctx.workspace, 'notes/gamma.txt'), 'utf8').trim() === GAMMA : false;
    await step(ctx, tui, 'edit', `Use the Edit tool to change ${GAMMA} in notes/gamma.txt to ${GAMMA}-EDITED. Then reply with exactly: SC_EDITED`, { marker: 'SC_EDITED' });
    ctx.result.gammaEdited = existsSync(join(ctx.workspace, 'notes/gamma.txt')) ? readFileSync(join(ctx.workspace, 'notes/gamma.txt'), 'utf8').trim() === `${GAMMA}-EDITED` : false;
    await step(ctx, tui, 'recall', 'Reply with exactly: SC_AFTER <the alpha code word from before>', { marker: `SC_AFTER ${ALPHA}` });
    Object.assign(ctx.result, await stopTui(ctx, tui));
  },
  /** Print mode: a tool turn, a denied write without an approver, and continuing a saved session. */
  async print(ctx) {
    const { ALPHA } = ctx.codes;
    ctx.result.read = await runPrint(ctx, ['-p', 'Use the Read tool to read notes/alpha.txt, then reply with exactly: SC_PRINT <its code word>']);
    ctx.result.read.matched = ctx.result.read.stdout.includes(`SC_PRINT ${ALPHA}`);
    ctx.result.write = await runPrint(ctx, ['-p', 'Use the Write tool to create notes/gamma.txt containing GAMMA. Then reply with exactly: SC_PRINT_WRITE <DONE or DENIED>']);
    ctx.result.write.fileExists = existsSync(join(ctx.workspace, 'notes/gamma.txt'));
    ctx.result.continued = await runPrint(ctx, ['-p', '--continue', 'Reply with exactly: SC_PRINT_CONT <the alpha code word from before>']);
    ctx.result.continued.matched = ctx.result.continued.stdout.includes(`SC_PRINT_CONT ${ALPHA}`);
    for (const key of ['read', 'write', 'continued'])
      process.stdout.write(`  [print] ${key}: exit ${ctx.result[key].code} ${ctx.result[key].matched === undefined ? '' : `matched=${ctx.result[key].matched}`}\n`);
  },
};

const selected = (process.env.SCENARIOS ?? Object.keys(scenarios).join(',')).split(',').map((name) => name.trim()).filter(Boolean);
const record = {
  startedAt: new Date().toISOString(),
  commit: execFileSync('/usr/bin/git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  dirty: execFileSync('/usr/bin/git', ['-C', REPO, 'status', '--porcelain'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length,
  hookPackages,
  model: MODEL,
  scenarios: {},
};
for (const name of selected) {
  if (!scenarios[name]) fail(`unknown scenario ${name}`);
  process.stdout.write(`scenario ${name}\n`);
  const ctx = makeContext(name);
  ctx.result = {};
  const startedAt = Date.now();
  try {
    await scenarios[name](ctx);
  } catch (error) {
    ctx.result.error = ctx.redact(String(error?.stack ?? error)).slice(0, 3000);
    process.stdout.write(`  [${name}] error: ${ctx.result.error.split('\n')[0]}\n`);
  }
  await pause(1500);
  const leftovers = nativePids();
  const filesWithCredential = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && statSync(path).size < 50_000_000 && readFileSync(path).toString('latin1').includes(credential)) filesWithCredential.push(relative(ctx.scratch, path));
    }
  };
  try { walk(ctx.scratch); } catch (error) { filesWithCredential.push(`walk failed: ${error.message}`); }
  record.scenarios[name] = {
    durationMs: Date.now() - startedAt,
    ...ctx.result,
    steps: ctx.steps,
    nativeLeftovers: leftovers,
    credential: { files: filesWithCredential, inTranscript: ctx.transcript.includes('<redacted>') },
  };
  writeFileSync(join(HERE, `scenario-${name}.txt`), ctx.transcript);
  rmSync(ctx.scratch, { recursive: true, force: true });
  process.stdout.write(`  [${name}] leftovers ${JSON.stringify(leftovers)} credential files ${filesWithCredential.length}\n`);
}
writeFileSync(join(HERE, 'result-scenarios.json'), `${JSON.stringify(record, null, 2)}\n`);
