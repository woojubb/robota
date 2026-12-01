// Real cost check for prompt-cache pricing. Drives the source CLI's TUI in a pseudo-terminal on the
// Anthropic provider configured like the vendor endpoint (no `baseURL` in settings, so the adapter sends
// its prompt-cache markers); the SDK's own ANTHROPIC_BASE_URL sends the requests to a local recording
// proxy in front of the AI gateway's Messages API, which bills cache reads and writes at list price.
// Two turns on one model, then `/cost`. Compares:
//   displayed   the `/cost` figure (4 decimals on screen)
//   persisted   the exact sum of the persisted turn snapshots' costUsd (session log)
//   gateway     the sum of the gateway's own per-request `cost` fields
//   expected    the proxy-recorded per-request usage priced at list price with cache read/write rates
//   uncached    the same usage priced as if the whole prompt billed at the input rate (the old figure)
// Environment: ROBOTA_REPO, AI_GATEWAY_API_KEY (never printed or written), MODEL (default
// claude-haiku-5-5), SDK_HOOK_PACKAGES (default agent-framework,agent-ui-terminal,agent-core,
// agent-session,agent-provider), MAX_REQUESTS (default 12), KEEP_SCRATCH=1.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const STARTED = Date.now();
const fail = (m) => { process.stderr.write(`tui-cache-cost.mjs: ${m}\n`); process.exit(2); };
const REPO = process.env.ROBOTA_REPO;
const KEY = process.env.AI_GATEWAY_API_KEY;
if (!REPO) fail('set ROBOTA_REPO');
if (!KEY) fail('AI_GATEWAY_API_KEY is not in the environment');
const MODEL = process.env.MODEL ?? 'claude-haiku-5-5';
const hookPackages = process.env.SDK_HOOK_PACKAGES ?? 'agent-framework,agent-ui-terminal,agent-core,agent-session,agent-provider';
const MAX_REQUESTS = Number(process.env.MAX_REQUESTS ?? 12);
// Vendor list prices (USD per million), https://platform.claude.com/docs/en/about-claude/pricing, 2026-12-01.
// Cache writes at the 5-minute rate (the TTL of the adapter's markers).
const PRICES = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, read: 0.01, write: 0.125, long: { above: 100_000, input: 0.5, output: 2.5, read: 0.05, write: 0.625 } },
  'claude-sonnet-5-5': { input: 2, output: 10, read: 0.1, write: 2.5 },
  'claude-haiku-4-5': { input: 1, output: 5, read: 0.1, write: 1.25 },
};
const NODE = process.execPath;
const repoRequire = createRequire(join(REPO, 'packages/agent-cli/package.json'));
const TSX = dirname(repoRequire.resolve('tsx/package.json'));
const { spawn: spawnPty } = repoRequire('@homebridge/node-pty-prebuilt-multiarch');

const scrub = (value) => {
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return text;
  return text.split(KEY).join('<redacted>').replace(/vck_[0-9A-Za-z_-]{16,}/g, '<redacted>');
};

// ---------- recording proxy ----------
const requests = [];
let admitted = 0;
const proxy = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    let parsed;
    try { parsed = JSON.parse(body.toString('utf8')); } catch { parsed = undefined; }
    const entry = { path: req.url, model: parsed?.model, max_tokens: parsed?.max_tokens, stream: parsed?.stream, hasEffort: parsed?.output_config?.effort !== undefined, cacheMarkers: (body.toString('utf8').match(/"cache_control"/g) ?? []).length };
    requests.push(entry);
    if (req.url?.includes('/messages') && !req.url.includes('count_tokens')) {
      admitted += 1;
      if (admitted > MAX_REQUESTS) { entry.status = 429; entry.local = 'request cap'; res.writeHead(429, { 'content-type': 'application/json' }); res.end('{"type":"error","error":{"type":"rate_limit_error","message":"local request cap"}}'); return; }
    }
    const headers = { ...req.headers, host: 'ai-gateway.vercel.sh' };
    delete headers['content-length'];
    if (!headers.authorization && headers['x-api-key']) headers.authorization = `Bearer ${headers['x-api-key']}`;
    const upstream = https.request({ host: 'ai-gateway.vercel.sh', path: req.url, method: req.method, headers: { ...headers, 'content-length': body.length } }, (up) => {
      entry.status = up.statusCode;
      res.writeHead(up.statusCode ?? 502, up.headers);
      const seen = [];
      up.on('data', (c) => { seen.push(c); res.write(c); });
      up.on('end', () => {
        res.end();
        const text = Buffer.concat(seen).toString('utf8');
        // Usage counts are cumulative across events (an endpoint may report input only at the end),
        // so each field's final value is the largest one seen.
        const usages = [];
        for (const line of text.split('\n')) {
          if (!line.startsWith('data:')) continue;
          try { const e = JSON.parse(line.slice(5)); const u = e.usage ?? e.message?.usage; if (u) usages.push(u); } catch {}
        }
        const final = (field) => { const v = usages.map((u) => u[field]).filter((x) => typeof x === 'number'); return v.length ? Math.max(...v) : undefined; };
        entry.inputTokens = final('input_tokens');
        entry.cacheRead = final('cache_read_input_tokens');
        entry.cacheWrite = final('cache_creation_input_tokens');
        entry.outputTokens = final('output_tokens');
        const costs = [...text.matchAll(/"cost":"?([0-9.eE-]+)"?/g)].map((m) => Number(m[1]));
        entry.gatewayCost = costs.length ? costs[costs.length - 1] : undefined;
        if (entry.status !== 200) entry.error = scrub(text).slice(0, 400);
      });
    });
    upstream.on('error', (error) => { entry.status = 502; entry.error = String(error.message); res.writeHead(502); res.end(); });
    upstream.end(body);
  });
});
await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
const PORT = proxy.address().port;

// ---------- disposable state ----------
const scratch = realpathSync(mkdtempSync('/tmp/claude-cache-cost-run-'));
const home = join(scratch, 'home');
const state = join(scratch, 'state');
const temporary = join(scratch, 'tmp');
const workspace = join(scratch, 'workspace');
for (const d of [home, state, temporary, workspace]) mkdirSync(d, { recursive: true, mode: 0o700 });
const ALPHA = `ALPHA-${randomBytes(3).toString('hex')}`;
const BETA = `BETA-${randomBytes(3).toString('hex')}`;
mkdirSync(join(workspace, 'notes'));
writeFileSync(join(workspace, 'notes', 'alpha.txt'), `${ALPHA}\n`);
writeFileSync(join(workspace, 'notes', 'beta.txt'), `${BETA}\n`);
const gitEnv = { PATH: '/usr/bin:/bin', HOME: home };
for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=acceptance', '-c', 'user.email=acceptance@localhost', 'commit', '-q', '-m', 'Scratch workspace']])
  execFileSync('/usr/bin/git', ['-C', workspace, ...args], { env: gitEnv });
writeFileSync(join(state, 'settings.json'), `${JSON.stringify({
  autoCompactThreshold: false,
  permissions: { allow: ['Read'] },
  currentProvider: 'gw',
  providers: { gw: { type: 'anthropic', model: MODEL, apiKey: '$ENV:AI_GATEWAY_API_KEY' } },
}, null, 2)}\n`);

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[()][B0]|[\x00-\x08\x0b-\x1f]/g;
const plain = (t) => t.replace(ANSI, '');
const squeezed = (t) => plain(t).replace(/\s+/g, '');
const hook = hookPackages === 'none' ? [] : ['--import', `${pathToFileURL(join(HERE, 'workspace-sdk-hook.mjs')).href}?repo=${encodeURIComponent(REPO)}&packages=${encodeURIComponent(hookPackages)}`];
const args = ['--require', join(TSX, 'dist/cjs/index.cjs'), '--import', pathToFileURL(join(TSX, 'dist/esm/index.mjs')).href, ...hook, '--conditions=product-source', join(REPO, 'packages/agent-cli/src/bin.ts'), '--restricted-workspace'];
const environment = { PATH: `${dirname(NODE)}:/usr/bin:/bin`, HOME: home, TMPDIR: temporary, ROBOTA_USER_STATE_DIR: state, PRODUCT_USER_STATE_DIR: state, ROBOTA_TELEMETRY_ENABLED: '0', TERM: 'xterm-256color', LANG: 'en_US.UTF-8', AI_GATEWAY_API_KEY: KEY, ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}` };
const record = {
  mode: 'real-tui-cache-cost', startedAt: new Date(STARTED).toISOString(),
  commit: execFileSync('/usr/bin/git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  dirty: execFileSync('/usr/bin/git', ['-C', REPO, 'status', '--porcelain'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length,
  hookPackages, model: MODEL, turns: [],
};
const pty = spawnPty(NODE, args, { name: 'xterm-256color', cols: 160, rows: 50, cwd: workspace, env: environment });
let output = '';
let exited;
pty.onData((c) => { output += c; });
const exitedPromise = new Promise((resolve) => pty.onExit((e) => { exited = e; resolve(e); }));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, timeout, label) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (pred()) return true; if (exited) throw new Error(`TUI exited waiting for ${label}`); await pause(250); }
  throw new Error(`timed out waiting for ${label}`);
}
async function type(text) { for (const k of text) { pty.write(k); await pause(12); } await pause(300); pty.write('\r'); }
async function turn(label, prompt, marker) {
  const from = output.length; const t0 = Date.now(); let error;
  await type(prompt);
  try { await waitFor(() => squeezed(output.slice(from)).includes(marker.replace(/\s+/g, '')), 240_000, label); } catch (e) { error = String(e?.message ?? e); }
  await pause(2000);
  record.turns.push({ label, matched: error === undefined, error, durationMs: Date.now() - t0, screenTail: scrub(plain(output.slice(from))).slice(-1200) });
  return error === undefined;
}
try {
  await waitFor(() => plain(output).length > 200, 120_000, 'the TUI to draw');
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && !plain(output).includes('Type a message')) {
    if (/Choose \[\d-\d\][^\n]*:\s*$/u.test(plain(output).trimEnd() + ' ')) { pty.write('\r'); await pause(1500); }
    await pause(500);
  }
  await waitFor(() => plain(output).includes('Type a message'), 60_000, 'the prompt input');
  await pause(2000);
  const first = await turn('first', 'Use the Read tool to read notes/alpha.txt, then reply with exactly: TUI_ONE <its code word>', `TUI_ONE ${ALPHA}`);
  if (first) await turn('second', 'Use the Read tool to read notes/beta.txt, then reply with exactly: TUI_TWO <the alpha code word from before>+<the beta code word>', `TUI_TWO ${ALPHA}+${BETA}`);
  const from = output.length;
  await type('/cost');
  try { await waitFor(() => /Cost:\s+\$[0-9.]+/.test(plain(output.slice(from))) || /Tokens:/.test(plain(output.slice(from))), 30_000, '/cost'); } catch (e) { record.costError = String(e.message); }
  await pause(1500);
  const costScreen = plain(output.slice(from));
  record.costScreen = scrub(costScreen).slice(-800);
  const tokens = /Tokens:\s+([\d,]+) input\s+\/\s+([\d,]+) output/.exec(costScreen);
  const cost = /Cost:\s+\$([0-9.]+)\s+\(([^)]*)\)/.exec(costScreen);
  record.displayed = { inputTokens: tokens ? Number(tokens[1].replace(/,/g, '')) : undefined, outputTokens: tokens ? Number(tokens[2].replace(/,/g, '')) : undefined, costUsd: cost ? Number(cost[1]) : undefined, pricedOn: cost?.[2] };
} catch (e) {
  record.error = scrub(String(e?.stack ?? e)).slice(0, 3000);
} finally {
  if (!exited) { pty.write('\x03'); await pause(800); pty.write('\x03'); await Promise.race([exitedPromise, pause(15_000)]); if (!exited) pty.kill('SIGKILL'); }
  await pause(1500);
  record.exit = exited ?? null;
  proxy.close();
}
const messageCalls = requests.filter((r) => r.path?.includes('/messages') && !r.path.includes('count_tokens') && r.status === 200);
const price = PRICES[MODEL];
const perRequest = messageCalls.map((r) => {
  const uncachedInput = r.inputTokens ?? 0; const read = r.cacheRead ?? 0; const write = r.cacheWrite ?? 0; const out = r.outputTokens ?? 0;
  const prompt = uncachedInput + read + write;
  const long = price?.long !== undefined && prompt > price.long.above;
  const rates = long ? price.long : price;
  const expected = price ? (uncachedInput * rates.input + read * rates.read + write * rates.write + out * rates.output) / 1e6 : undefined;
  const uncached = price ? (prompt * rates.input + out * rates.output) / 1e6 : undefined;
  return { ...r, prompt, long, expected, uncached };
});
const sum = (k) => perRequest.reduce((a, r) => a + (r[k] ?? 0), 0);
record.requests = perRequest;
record.totals = {
  calls: perRequest.length,
  callsWithMarkers: perRequest.filter((r) => r.cacheMarkers > 0).length,
  promptTokens: sum('prompt'), cacheReadTokens: sum('cacheRead'), cacheWriteTokens: sum('cacheWrite'), outputTokens: sum('outputTokens'),
  gatewayCost: Number(sum('gatewayCost').toFixed(8)), expectedCost: Number(sum('expected').toFixed(8)),
  uncachedCost: Number(sum('uncached').toFixed(8)),
  displayedCost: record.displayed?.costUsd,
};
// The session log: exact persisted turn costs and the cache counts on each persisted provider call.
const persisted = { observations: new Map(), calls: new Map() };
const visit = (value) => {
  if (Array.isArray(value)) { for (const item of value) visit(item); return; }
  if (value === null || typeof value !== 'object') return;
  if (value.type === 'usage-observation' && value.data?.usage) persisted.observations.set(value.id ?? JSON.stringify(value.data), value.data.usage);
  if (value.type === 'provider-call-trace' && value.data) persisted.calls.set(value.id ?? JSON.stringify(value.data), value.data);
  for (const child of Object.values(value)) visit(child);
};
const walkState = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walkState(p); else if (e.isFile() && /\.(json|jsonl)$/.test(e.name) && statSync(p).size < 50_000_000) { const text = readFileSync(p, 'utf8'); try { visit(JSON.parse(text)); } catch { for (const line of text.split('\n')) { try { visit(JSON.parse(line)); } catch {} } } } } };
try { walkState(state); } catch (e) { record.persistedError = String(e.message); }
const observations = [...persisted.observations.values()];
const calls = [...persisted.calls.values()];
record.persisted = {
  turnSnapshots: observations.length,
  costUsd: Number(observations.reduce((a, u) => a + (u.costUsd ?? 0), 0).toFixed(8)),
  unpricedTurns: observations.filter((u) => u.costUsd === undefined).length,
  providerCalls: calls.length,
  callCacheReadTokens: calls.reduce((a, c) => a + (c.cacheReadTokens ?? 0), 0),
  callCacheWriteTokens: calls.reduce((a, c) => a + (c.cacheWriteTokens ?? 0), 0),
  callPromptTokens: calls.reduce((a, c) => a + (c.promptTokens ?? 0), 0),
};
const filesWithKey = [];
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile() && statSync(p).size < 50_000_000 && readFileSync(p).toString('latin1').includes(KEY)) filesWithKey.push(relative(scratch, p)); } };
try { walk(scratch); } catch (e) { filesWithKey.push(`walk failed: ${e.message}`); }
record.credential = { filesUnderScratchContainingIt: filesWithKey, inTerminalOutput: output.includes(KEY) };
if (!process.env.KEEP_SCRATCH) rmSync(scratch, { recursive: true, force: true });
record.durationMs = Date.now() - STARTED;
const name = process.env.RESULT_NAME ?? 'result';
writeFileSync(join(HERE, `${name}.json`), `${scrub(JSON.stringify(record, null, 2))}\n`);
writeFileSync(join(HERE, `${name}-output.txt`), scrub(plain(output)));
process.stdout.write(`${scrub(JSON.stringify({ turns: record.turns.map((t) => ({ label: t.label, matched: t.matched, durationMs: t.durationMs })), displayed: record.displayed, totals: record.totals, persisted: record.persisted, exit: record.exit, credential: record.credential, error: record.error, costError: record.costError }, null, 2))}\n`);
