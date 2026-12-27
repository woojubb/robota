// Exercise the shell's trust/daemon commands and the serve transport in the actual packaged binary.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { dirname, join as pjoin } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { buildBundledRuntimeChildEnv } from './child-env.mjs';
import { buildProductTestEnvironment, readDesktopTestIdentity } from './product-fixture.mjs';
import { buildDaemonStartSpawn, parseDaemonStartOutput } from '../dist/electron/sidecar.js';
import { respond } from '../../../packages/agent-cli/src/__tests__/helpers/provider-wire-fixture.ts';
import { stopFixtureBroker } from '../../../packages/agent-cli/scripts/e2e-native-file-authority.mjs';

const appDirectory = pjoin(dirname(fileURLToPath(import.meta.url)), '..');
const identity = readDesktopTestIdentity(pjoin(appDirectory, 'dist', 'electron'));
if (!identity) throw new Error('Generated desktop product identity not found.');
const home = mkdtempSync(join(tmpdir(), 'bundle-home-'));
const productFixture = buildProductTestEnvironment(join(home, 'product-config'), identity);
const desktopExecutable = identity.identity.desktopExecutableName;
const releaseDir = pjoin(dirname(fileURLToPath(import.meta.url)), '..', 'release');
const BIN =
  process.platform === 'darwin'
    ? pjoin(
        releaseDir,
        `mac${process.arch === 'x64' ? '' : `-${process.arch}`}`,
        `${identity.identity.cliName}-desktop.app`,
        'Contents',
        'Resources',
        desktopExecutable,
      )
    : process.platform === 'win32'
      ? pjoin(releaseDir, `win${process.arch === 'x64' ? '' : `-${process.arch}`}-unpacked`, 'resources', `${desktopExecutable}.exe`)
      : pjoin(releaseDir, `linux${process.arch === 'x64' ? '' : `-${process.arch}`}-unpacked`, 'resources', desktopExecutable);
if (!existsSync(BIN)) throw new Error(`Packaged runtime not found: ${BIN}`);

const freePort = () =>
  new Promise((res, rej) => {
    const s = createServer();
    s.on('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });

const waitTcp = async (port, budget) => {
  const end = Date.now() + budget;
  for (;;) {
    const ok = await new Promise((res) => {
      const s = connect({ host: '127.0.0.1', port });
      const done = (v) => {
        s.destroy();
        res(v);
      };
      s.once('connect', () => done(true));
      s.once('error', () => done(false));
      s.setTimeout(400, () => done(false));
    });
    if (ok) return;
    if (Date.now() >= end) throw new Error('serve host did not come up');
    await new Promise((r) => setTimeout(r, 200));
  }
};

const drive = (url, predicate, timeout) =>
  new Promise((res) => {
    const frames = [];
    const ws = new WebSocket(url);
    let settled = false;
    const finish = (timedOut, closed) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      try {
        ws.close();
      } catch {
        /* socket already closing */
      }
      res({ frames, timedOut, closed });
    };
    const t = setTimeout(() => finish(true, false), timeout);
    const send = (frame) => ws.send(JSON.stringify(frame));
    ws.onmessage = (e) => {
      try {
        frames.push(JSON.parse(String(e.data)));
      } catch {
        return;
      }
      if (predicate(frames, send)) finish(false, false);
    };
    ws.onclose = () => finish(false, true);
  });

const binCwd = mkdtempSync(join(tmpdir(), 'bundle-bin-'));
// macOS's default temp directory is too long for the daemon's Unix control socket.
const runtime = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'rg-'));
const userRoot = productFixture.environment.PRODUCT_USER_STATE_DIR;
const projectState = productFixture.environment.PRODUCT_PROJECT_STATE_DIR;
mkdirSync(join(binCwd, projectState), { recursive: true });
mkdirSync(userRoot, { recursive: true });

// First use can fail after the launcher's pipes have closed. A rejected key must fail just
// that turn, leaving the same connection usable for a new prompt.
const refusedPrompt = 'Check provider access.';
const nextPrompt = 'Send a short reply.';
const prompts = [];
const provider = createHttpServer(async (request, response) => {
  try {
    let body = '';
    for await (const chunk of request) body += chunk;
    const wire = JSON.parse(body);
    // A separate title request after the first reply is not another user submission.
    const main = Boolean(wire.tools?.length);
    if (main) prompts.push(wire.messages.at(-1).content);
    if (main && prompts.length === 1) {
      response.writeHead(401, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'invalid_api_key', message: 'Fixture key refused' } }));
      return;
    }
    respond(
      'openai',
      response,
      wire.stream === true,
      prompts.length,
      undefined,
      main ? 'DAEMON_REPLY' : 'Fixture conversation',
    );
  } catch {
    response.writeHead(400).end();
  }
});

let child;
let stderr = '';

let ok = true;
const check = (label, cond) => {
  console.log(`${cond ? '✓' : '✗'} ${label}`);
  if (!cond) ok = false;
};

try {
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  writeFileSync(join(userRoot, 'settings.json'), JSON.stringify({
    currentProvider: 'openai',
    providers: {
      openai: {
        type: 'openai', model: 'fixture-model', apiKey: 'bundle-dummy',
        baseURL: `http://127.0.0.1:${provider.address().port}/v1`,
        options: { apiSurface: 'chat-completions' },
      },
    },
  }));

  const token = 'bundle-nonce-0123456789abcdef';
  const port = await freePort();
  const url = (t = token) => `ws://127.0.0.1:${port}?token=${encodeURIComponent(t)}`;

  const serveEnv = buildBundledRuntimeChildEnv({
    path: process.env.PATH,
    home,
    token,
    port,
    systemRoot: process.env.SystemRoot,
    productEnvironment: productFixture.environment,
  });
  const { PRODUCT_WS_TOKEN: _token, PRODUCT_WS_PORT: _port, ...baseCliEnv } = serveEnv;
  const cliEnv = { ...baseCliEnv, XDG_RUNTIME_DIR: runtime };
  const exec = promisify(execFile);
  const runCli = (args) => exec(BIN, args, { cwd: binCwd, env: cliEnv, timeout: 30000 });
  const trust = JSON.parse((await runCli(['trust', 'status', '--json'])).stdout);
  check('desktop: bundled CLI reports workspace trust as JSON', typeof trust.askable === 'boolean');
  const start = buildDaemonStartSpawn(BIN, cliEnv, { restricted: true });
  try {
    const started = await runCli(start.args);
    const endpoint = parseDaemonStartOutput(started.stdout);
    if (!endpoint)
      throw new Error('Bundled daemon start did not report a valid loopback endpoint.');
    let submitted = false;
    let refused = false;
    const authed = await drive(endpoint.url, (frames, send) => {
      const frame = frames.at(-1);
      if (!submitted && frame.type === 'messages') {
        submitted = true;
        send({ type: 'submit', prompt: refusedPrompt });
      } else if (submitted && !refused && frame.type === 'error' && frame.code === 'auth') {
        refused = true;
        send({ type: 'submit', prompt: nextPrompt });
      } else if (['complete', 'error', 'protocol_error'].includes(frame.type)) {
        return true;
      }
      return false;
    }, 8000);
    check(
      'desktop: bundled daemon connects with its own launch nonce',
      authed.frames.some((m) => m.type === 'messages'),
    );
    check(
      'desktop: a rejected first prompt leaves the same connection usable without replay',
      refused &&
        authed.frames.at(-1)?.type === 'complete' &&
        authed.frames.some((frame) => frame.type === 'text_delta' && frame.delta === 'DAEMON_REPLY') &&
        prompts.length === 2 &&
        prompts[0] === refusedPrompt &&
        prompts[1] === nextPrompt,
    );
    const live = JSON.parse((await runCli(['daemon', 'status', '--json'])).stdout);
    check('desktop: the original daemon survived both turns', live.running && live.id === endpoint.id);
    const reused = parseDaemonStartOutput((await runCli(start.args)).stdout);
    check(
      'desktop: reopening reuses the workspace daemon',
      reused?.id === endpoint.id && reused?.url === endpoint.url,
    );
  } catch (error) {
    console.error('Packaged daemon startup check failed:', error);
    throw error;
  } finally {
    await runCli(['daemon', 'stop']);
  }
  const stopped = JSON.parse((await runCli(['daemon', 'status', '--json'])).stdout);
  check('desktop: bundled CLI stops its workspace daemon', stopped.running === false);

  child = spawn(BIN, ['--serve', '--no-session-persistence'], {
    cwd: binCwd,
    env: serveEnv,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  try {
    await waitTcp(port, 20000);
  } catch (error) {
    throw new Error(`${error.message}; packaged runtime stderr: ${stderr}`);
  }

  // Authed nonce connection → the session `messages` snapshot arrives (handshake complete).
  const authed = await drive(
    url(),
    (f) => f.some((m) => m.type === 'messages'),
    8000,
  );
  check(
    'bundled runtime accepts the launch nonce (handshake → messages snapshot)',
    authed.frames.some((m) => m.type === 'messages'),
  );

  // Wrong token → closed before any session data.
  const bad = await drive(
    url('wrong'),
    (f) => f.some((m) => m.type === 'messages'),
    3000,
  );
  check(
    'wrong nonce is rejected before any session data',
    bad.closed && !bad.frames.some((m) => m.type === 'messages'),
  );

  // Clean SIGTERM shutdown.
  const exited = await new Promise((res) => {
    const timer = setTimeout(() => res({ timeout: true }), 8000);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      res({ code, signal });
    });
    child.kill('SIGTERM');
  });
  const successfulShutdown =
    process.platform === 'win32'
      ? exited.code === 0 || (exited.code === null && exited.signal === 'SIGTERM')
      : exited.code === 0 && exited.signal === null;
  check(
    'SIGTERM shuts the bundled runtime down cleanly',
    !exited.timeout && successfulShutdown,
  );
} catch (error) {
  console.error('Packaged runtime check failed:', error);
  throw error;
} finally {
  provider.close();
  provider.closeAllConnections();
  if (child && child.exitCode === null && child.signalCode === null) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Bundled runtime did not exit after SIGKILL.')), 5_000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      if (!child.kill('SIGKILL')) {
        clearTimeout(timer);
        reject(new Error('Bundled runtime could not be killed.'));
      }
    });
  }
  await stopFixtureBroker(productFixture.environment);
  for (const fixture of [binCwd, home, runtime]) {
    const timer = setTimeout(() => {
      console.error(`Fixture cleanup timed out: ${fixture}`);
      process.exit(1);
    }, 15_000);
    try { await rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    finally { clearTimeout(timer); }
  }
}

console.log(ok ? '\nbundled-runtime e2e PASSED' : '\nbundled-runtime e2e FAILED');
process.exit(ok ? 0 : 1);
