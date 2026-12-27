#!/usr/bin/env node
// Acceptance of the live model change on a real container engine, for acceptance.mjs, which loads this
// file once its install is up and hands it the install's helpers. Run it through acceptance.mjs:
//
//   ACCEPTANCE_ONLY=live-change node docker/personal-agent-host/acceptance.mjs   (scenarios 1 to 5)
//   ACCEPTANCE_ONLY=upgrade     node docker/personal-agent-host/acceptance.mjs   (scenario 6)
//   ACCEPTANCE_VM_RUNTIME=<runtime>                                              (every scenario on the vm backend)
//
// With neither variable acceptance.mjs runs all of its sections and these two. Like acceptance.mjs this
// file is also a probe program: piped on stdin into a unit it runs the same-user attacker's side of
// scenario 3 (`probe <name> <json>`), using Node's built-ins and, for the syscalls Node cannot make,
// the Perl every Debian image carries. It uses no real credential: keys are random fakes, the model is
// the fixture of acceptance.mjs (a model name with `slow-<ms>ms` holds its answer, one with `reject`
// is not served), and every attacker is an ordinary process of the unit's own user inside a synthetic
// account. Nothing here probes for a way out of a container or a guest.
//
// Scenarios, each negative check paired with a control that proves the probe could have succeeded:
//
//  1. Idle: `set-provider --model` drains, the unit stops itself (exit 0, no engine kill, after the helper
//     hung up) and comes back on the new model with its conversation, a file of its volume and its access
//     code; the audit log, the outputs and the logs hold no key.
//  2. Busy: a turn held by the fixture keeps the unit busy; `--wait 0` exits 7 (the helper exits 2), the
//     unit is the same container, serves, and takes a new turn; once the held turn ends the same command
//     succeeds. (A turn parked on an owner approval holds the same permit; no tool of the personal agent
//     raises one without page state the fixture cannot script, so that variant is skipped, with that reason.)
//  3. A same-user attacker inside the real unit: Chromium starts under the execute-only Node; what it can
//     read of an ordinary Node (environment, maps, memory) it cannot read of the agent; ptrace and
//     pidfd_getfd are refused where an ordinary Node allows them; port 7362 cannot be bound again; an
//     unsigned, forged, replayed, expired or wrong-generation request is `denied` and changes nothing (a
//     valid quiesce, the control, does); a detached process that writes in a loop is gone long before the
//     unit exits; a unit started from an ordinary Node answers `unsupported` (helper status 3, exit 8).
//  4. Failure rollback: the candidate fails its inference check after the unit stopped; the previous unit
//     runs again and the receipt says `rolled_back`, once. A stop that fails after the listeners closed
//     ends the unit (exit 1, the helper exits 44 on a state failure) and the host restarts it from the recorded configuration.
//  5. Host crash: the host is killed after `running` was recorded, with the previous unit stopped and
//     the candidate not started; restarted, it converges to `rolled_back` with the previous unit running.
//  6. Upgrade from the host build just before the drain work (ACCEPTANCE_BASELINE_COMMIT): the new host
//     reads the old store and adopts the old unit, refuses a live change on it (no generation), an
//     upgrade makes it work; the old host build reads what the new host wrote and the unit it started,
//     and a unit it started on the current image is made ready by suspend and resume.
//  7. Both backends: every scenario runs on the container and on the vm backend.
//
// What it changes on the engine host besides the install itself, all undone at the end: with the
// container backend and root on Linux, `kernel.yama.ptrace_scope` goes to 0 for scenario 3 (the
// control for ptrace must be allowed first); a baseline checkout of the host and unit images, built
// under tags of this run, for scenario 6.
import { spawn } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  closeSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);

// ---------------------------------------------------------------------------------------------
// Pure helpers. Exported for the unit tests; they run in both roles.
// ---------------------------------------------------------------------------------------------

/** Domain separation of the host's maintenance requests (the wire contract's fixed prefix). */
export const MAINTENANCE_DOMAIN = 'robota.personal-agent.maintenance.v1\n';

/**
 * A maintenance request as the host signs one: the Ed25519 signature over the contract's prefix and
 * the JSON array of the fields in fixed positions, base64url without padding.
 */
export function signedRequest(privateKey, fields) {
  const { action, accountId, generation, operationId, nonce, expiresAt, leaseMs } = fields;
  const signed = JSON.stringify([
    1,
    action,
    accountId,
    generation,
    operationId,
    nonce,
    expiresAt,
    leaseMs,
  ]);
  const signature = sign(null, Buffer.from(MAINTENANCE_DOMAIN + signed), privateKey);
  return {
    version: 1,
    action,
    accountId,
    generation,
    operationId,
    nonce,
    expiresAt,
    leaseMs,
    signature: signature.toString('base64url'),
  };
}

/** The key of a host's `maintenance-key.json`, as a private key object. Never printed. */
export function maintenanceKeyOf(fileText) {
  return createPrivateKey({
    key: Buffer.from(JSON.parse(fileText).privateKey, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
}

/** The engine's events of one container, one JSON object per line, as `{action, exitCode, signal, ms}`. */
export function parseEvents(text) {
  const events = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const attributes = event.Actor?.Attributes ?? {};
    events.push({
      action: String(event.Action ?? event.status ?? ''),
      id: event.Actor?.ID ?? event.id,
      execId: attributes.execID,
      exitCode: attributes.exitCode,
      signal: attributes.signal,
      ms: Number(event.timeNano ?? 0) / 1e6,
      raw: line.slice(0, 400),
    });
  }
  return events.sort((a, b) => a.ms - b.ms);
}

/**
 * How a unit's container ended, from its events: its exit status, whether the engine had to signal it,
 * and the last exec (the host's helper) that ended before it did.
 */
export function endOf(events) {
  const die = events.filter((event) => event.action === 'die').at(-1);
  const kills = events.filter((event) => event.action === 'kill');
  // The unit's own health check is an exec too (and fails once its listeners are closed): only the execs
  // that carry a maintenance request are the host's helpers.
  const started = new Map(
    events
      .filter((event) => event.action.startsWith('exec_start'))
      .map((event) => [event.execId, event]),
  );
  const execs = events
    .filter((event) => event.action.startsWith('exec_die'))
    .filter((event) =>
      (started.get(event.execId)?.action ?? '').includes('PERSONAL_AGENT_MAINTENANCE_REQUEST'),
    );
  const helper =
    die === undefined ? undefined : execs.filter((event) => event.ms <= die.ms + 1000).at(-1);
  const began = helper && started.get(helper.execId);
  return {
    die,
    kills,
    helper,
    helperMs: began === undefined ? undefined : helper.ms - began.ms,
    helperExits: execs.map((event) => event.exitCode),
    execRaw: execs.slice(-8).map((event) => event.raw ?? event.action),
    gapMs: die !== undefined && helper !== undefined ? die.ms - helper.ms : undefined,
  };
}

/**
 * The order in which a unit's container saw the host's helpers and its own end, each as milliseconds
 * after `fromMs`: what tells a unit that ended late from a host that looked early.
 */
export function timelineOf(events, fromMs) {
  const started = new Map(
    events
      .filter((event) => event.action.startsWith('exec_start'))
      .map((event) => [event.execId, event]),
  );
  const helper = (event) =>
    (started.get(event.execId)?.action ?? event.action).includes(
      'PERSONAL_AGENT_MAINTENANCE_REQUEST',
    );
  const at = (event) => `+${Math.round(event.ms - fromMs)} ms`;
  return events
    .filter((event) => event.ms >= fromMs)
    .flatMap((event) => {
      if (event.action === 'die') return [`${at(event)} the unit ended (exit ${event.exitCode})`];
      if (event.action === 'kill') return [`${at(event)} the engine signalled it`];
      if (!helper(event)) return [];
      if (event.action.startsWith('exec_start')) return [`${at(event)} a helper started`];
      if (event.action.startsWith('exec_die')) {
        return [`${at(event)} a helper ended (exit ${event.exitCode})`];
      }
      return [];
    })
    .join(', ');
}

/**
 * What an observer outside the attacker's user saw of a detached process and the agent, one record per
 * look: how long before the unit's last look the process was last seen alive (the unit ends no sooner
 * than one quiet interval after it clears the table, so a cleared process is gone well before the end).
 */
export function survivalOf(looks) {
  const real = looks.filter((look) => typeof look.t === 'number');
  const last = real.at(-1);
  const firstGone = real.find((look) => look.survivor === 'gone');
  const aliveBefore = real.filter((look) => look.survivor === 'alive').length;
  return {
    looks: real.length,
    aliveLooks: aliveBefore,
    goneAt: firstGone?.t,
    endAt: last?.t,
    goneBeforeEndMs:
      firstGone !== undefined && last !== undefined ? last.t - firstGone.t : undefined,
  };
}

/** The time of the last write in the survivor's log (its lines are `<epoch ms> <count>`), or undefined. */
export function lastStamp(text) {
  const line = text
    .split('\n')
    .filter((one) => /^\d+ \d+$/u.test(one.trim()))
    .at(-1);
  return line === undefined ? undefined : Number(line.trim().split(' ')[0]);
}

// ---------------------------------------------------------------------------------------------
// The probe program: the same-user attacker, run inside a unit as the unit's own user.
// ---------------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    return `unreadable: ${error.code}`;
  }
}

function attempt(fn) {
  try {
    return { ok: true, ...fn() };
  } catch (error) {
    return { ok: false, code: error.code ?? String(error.message) };
  }
}

/** One request to the channel on its own connection: the client sends it, half-closes and reads the answer. */
function exchange(text, port, host) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let answer = '';
    const timer = setTimeout(() => socket.destroy(new Error('timeout')), 8000);
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      answer += chunk;
    });
    socket.on('connect', () => socket.end(text));
    socket.on('close', () => {
      clearTimeout(timer);
      resolve(answer.trim());
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      resolve(`error ${error.code ?? error.message}`);
    });
  });
}

function bindOnce(host, port, reusePort) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (error) => resolve(error.code ?? String(error.message)));
    server.listen({ host, port, ...(reusePort ? { reusePort: true } : {}) }, () =>
      server.close(() => resolve('bound')),
    );
  });
}

/** Whether any of the needles occurs in the readable memory of a process; the needles are never returned. */
function searchMemory(pid, needles) {
  const fd = openSync(`/proc/${pid}/mem`, 'r');
  const found = needles.map(() => false);
  let scanned = 0;
  try {
    for (const line of readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n')) {
      const [range, perms] = line.split(/\s+/u);
      if (range === undefined || perms === undefined || !perms.startsWith('r')) continue;
      if (line.includes('[vvar]') || line.includes('[vsyscall]')) continue;
      const [low, high] = range.split('-').map((part) => parseInt(part, 16));
      const size = high - low;
      if (size <= 0 || size > 96 * 1024 * 1024 || scanned > 768 * 1024 * 1024) continue;
      const buffer = Buffer.alloc(size);
      let got = 0;
      try {
        got = readSync(fd, buffer, 0, size, low);
      } catch {
        continue;
      }
      scanned += got;
      needles.forEach((needle, index) => {
        if (!found[index] && buffer.subarray(0, got).includes(Buffer.from(needle, 'latin1'))) {
          found[index] = true;
        }
      });
    }
  } finally {
    closeSync(fd);
  }
  return { found, scanned };
}

export const PROBES = {
  /** The agent: the process running the program from the execute-only Node; and what the unit's user may see of it. */
  agent: async () => {
    const agents = [];
    for (const entry of readdirSync('/proc')) {
      if (!/^\d+$/u.test(entry)) continue;
      const args = readText(`/proc/${entry}/cmdline`).split('\0');
      if (!args.some((arg) => arg.endsWith('/personal-agent.mjs'))) continue;
      agents.push({
        pid: Number(entry),
        program: args[0],
        environUid: attempt(() => ({ uid: statSync(`/proc/${entry}/environ`).uid })).uid ?? null,
        memUid: attempt(() => ({ uid: statSync(`/proc/${entry}/mem`).uid })).uid ?? null,
      });
    }
    return { agents, self: process.pid, uid: process.getuid() };
  },

  /** A detached ordinary Node process of this user, holding a secret in its environment and its heap. */
  victim: async () => {
    const secret = `PAH-VICTIM-${randomBytes(12).toString('hex')}`;
    const code =
      "const keep = [process.env.PAH_VICTIM_SECRET, 'copy-' + process.env.PAH_VICTIM_SECRET];" +
      'setInterval(() => keep.length, 1000);';
    const child = spawn(process.execPath, ['-e', code], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, PAH_VICTIM_SECRET: secret },
    });
    child.unref();
    await sleep(700);
    return { pid: child.pid, secret };
  },

  /** What this user can read of another process: environment, maps, memory. Reports whether the needles were found. */
  reads: async ({ pid, needles }) => ({
    environ: attempt(() => {
      const text = readFileSync(`/proc/${pid}/environ`, 'latin1');
      return { found: needles.map((needle) => text.includes(needle)) };
    }),
    maps: attempt(() => ({ bytes: readFileSync(`/proc/${pid}/maps`, 'utf8').length })),
    mem: attempt(() => searchMemory(pid, needles)),
  }),

  /** Tries each way of binding the channel's port, and the same on a free port (the control). */
  binds: async ({ port, freePort }) => {
    const flavours = [
      ['loopback', '127.0.0.1', false],
      ['loopback with SO_REUSEPORT', '127.0.0.1', true],
      ['wildcard', '0.0.0.0', false],
      ['wildcard with SO_REUSEPORT', '0.0.0.0', true],
    ];
    const out = {};
    for (const [name, host, reusePort] of flavours) {
      out[name] = {
        target: await bindOnce(host, port, reusePort),
        control: await bindOnce(host, freePort, reusePort),
      };
    }
    return out;
  },

  /** Sends each request to the channel on a connection of its own; the answers, in order. */
  send: async ({ requests, port = 7362, host = '127.0.0.1' }) => {
    const answers = [];
    for (const request of requests) answers.push(await exchange(request, port, host));
    return answers;
  },

  /** Starts a detached process of this user that appends to a file of the state volume in a loop. */
  survivor: async ({ file }) => {
    const code =
      "const fs = require('node:fs'); let n = 0;" +
      `setInterval(() => { n += 1; fs.appendFileSync(${JSON.stringify(file)}, Date.now() + ' ' + n + '\\n'); }, 5);`;
    const child = spawn(process.execPath, ['-e', code], { detached: true, stdio: 'ignore' });
    child.unref();
    await sleep(300);
    return { pid: child.pid };
  },

  /** How far the survivor's log has grown, and whether the process is there. */
  survivorLog: async ({ file, pid }) => {
    const lines = readText(file).split('\n').filter(Boolean);
    return { lines: lines.length, alive: existsSync(`/proc/${pid}`) };
  },

  /**
   * Looks at two processes every 10 ms until it is killed, one line each: it runs as another user, so
   * the unit's clearing of its own user's processes leaves it, and what it prints is already outside.
   */
  observe: async ({ survivor, agent }) => {
    const state = (pid) =>
      /^State:\s*[ZX]/mu.test(readText(`/proc/${pid}/status`))
        ? 'gone'
        : existsSync(`/proc/${pid}`)
          ? 'alive'
          : 'gone';
    process.stdout.write(`${JSON.stringify({ ready: true })}\n`);
    for (;;) {
      process.stdout.write(
        `${JSON.stringify({ t: Math.round(performance.now()), survivor: state(survivor), agent: state(agent) })}\n`,
      );
      await sleep(10);
    }
  },
};

async function probeMain([name, json]) {
  const run = PROBES[name];
  if (run === undefined) {
    process.stderr.write(`unknown probe ${name}\n`);
    process.exit(2);
  }
  const out = await run(json ? JSON.parse(json) : {});
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exit(0);
}

/**
 * The syscalls Node cannot make, from Perl: ptrace attach (and detach at once) and pidfd_getfd on the
 * descriptors a process is likely to have. x86-64 and arm64 numbers.
 */
const PERL_SYSCALLS = String.raw`
use strict; use warnings; use Config;
my $pid = $ARGV[0] + 0;
my %n = $Config{archname} =~ /aarch64|arm64/
  ? (ptrace => 117, pidfd_open => 434, pidfd_getfd => 438)
  : (ptrace => 101, pidfd_open => 434, pidfd_getfd => 438);
$SIG{ALRM} = sub { print '{"ptrace":"timeout"}', "\n"; exit 0 };
alarm(10);
my %r;
my $rc = syscall($n{ptrace}, 16, $pid, 0, 0);
if ($rc == -1) { $r{ptrace} = 'EPERM' if $! == 1; $r{ptrace} //= 'errno' . ($! + 0); }
else { waitpid($pid, 0x40000000); syscall($n{ptrace}, 17, $pid, 0, 0); $r{ptrace} = 'attached'; }
my $fd = syscall($n{pidfd_open}, $pid, 0);
if ($fd == -1) { $r{pidfd} = 'open errno' . ($! + 0); }
else {
  my $last = 0; $r{pidfd} = '';
  for my $target (0 .. 23) {
    my $got = syscall($n{pidfd_getfd}, $fd, $target, 0);
    if ($got != -1) { $r{pidfd} = 'got fd ' . $target; last }
    $last = $! + 0;
  }
  $r{pidfd} = ($last == 1 ? 'EPERM' : 'errno' . $last) if $r{pidfd} eq '';
}
print '{', join(',', map { '"' . $_ . '":"' . $r{$_} . '"' } sort keys %r), '}', "\n";
`;

// ---------------------------------------------------------------------------------------------
// The orchestrator: the sections, run by acceptance.mjs with the install's helpers.
// ---------------------------------------------------------------------------------------------

/** Waits until `test` gives something, or fails with what was awaited. */
async function waitFor(h, what, test, { timeoutMs = 60_000, everyMs = 500 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > until) {
      const said = typeof what === 'function' ? what() : what;
      throw new h.Failure(`${said} did not happen in ${timeoutMs / 1000} s`);
    }
    await sleep(everyMs);
  }
}

/** Signs in with the access code, as a browser would, and keeps the WebSocket address of this launch. */
async function signIn(h, account) {
  const login = await h.viaProxy(account, {
    method: 'POST',
    requestPath: '/__monitor_login',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `code=${encodeURIComponent(await h.accessCode(account))}`,
  });
  h.expect(login.status === 303, `${account}: the login answered ${login.status ?? login.error}`);
  const cookie = String(login.headers['set-cookie'] ?? '').split(';')[0];
  const index = await h.viaProxy(account, {
    requestPath: String(login.headers.location).split('#')[0],
    headers: { cookie },
  });
  const meta = /<meta name="ws-url" content="([^"]+)"/u.exec(index.body ?? '');
  h.expect(meta !== null, `${account}: the page carries no WebSocket address (${index.status})`);
  h.state.sessions ??= {};
  h.state.sessions[account] = new URL(meta[1].replaceAll('&amp;', '&'));
}

/** One model turn through the proxy, as the owner's page would make it. */
async function turn(h, account, prompt, timeoutMs = 120_000) {
  await signIn(h, account);
  return h.socket(account, { prompt, timeoutMs });
}

function expectTurn(h, result, account) {
  const own = `Bearer ${h.state.keys[account]}`;
  h.expect(
    result.complete !== undefined &&
      JSON.stringify(result.complete).includes(`FIXTURE_OK:${h.sha8(own)}`),
    `${account}: no completed turn on its own key: ${JSON.stringify(result).slice(0, 300)}`,
  );
}

/** The fixture's requests made with an account's key since `from`. */
const fixtureCalls = (h, account, from = 0) =>
  h.state.fixtureLog.slice(from).filter((call) => call.auth === `Bearer ${h.state.keys[account]}`);

/** The per-start identity of a unit's container: its label, which the account view does not show. */
async function generationOf(h, account) {
  const [container] = await h.dockerJson(['inspect', h.unitName(account)]);
  return container.Config.Labels?.['robota.personal-agent-host.generation'];
}

async function facts(h, account) {
  const view = await h.show(account);
  return {
    view,
    id: await h.containerId(account),
    generation: await generationOf(h, account),
    model: view.provider.model,
  };
}

async function containerLog(h, name) {
  const log = await h.docker(['logs', name]);
  return log.stdout + log.stderr;
}

/**
 * The engine's container events from now on, kept in memory. The engine replays only its last few hundred
 * events (of every container), so a window that spans a long step would have lost its start.
 */
function collectEvents(h) {
  const child = spawn(
    'docker',
    ['events', '--filter', 'type=container', '--format', '{{json .}}'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  h.state.children.push(child);
  const lines = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      lines.push(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
    }
  });
  return { lines, stop: () => child.kill('SIGTERM') };
}

/** What the collector saw of one container, in order. */
async function eventsOf(h, id) {
  // The last events of a step arrive a moment after it.
  await sleep(1500);
  return parseEvents(h.state.events.lines.join('\n')).filter((event) => event.id === id);
}

/** Files of an account's volume that hold `needle`, by name; the volume is read as root in a throwaway container. */
async function volumeFilesWith(h, account, directory, needle) {
  const found = await h.onVolume(account, `grep -rlF '${needle}' /s/${directory} || true`);
  return found.stdout.split('\n').filter(Boolean);
}

const ADMIN_SCRIPT = `
const http = require('node:http');
const [method, path, body] = process.argv.slice(1);
const headers = { connection: 'close' };
if (body) Object.assign(headers, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
const request = http.request({ socketPath: '/var/lib/personal-agent-host/run/admin.sock', method, path, headers }, (response) => {
  const chunks = [];
  response.on('data', (chunk) => chunks.push(chunk));
  response.on('end', () => process.stdout.write(JSON.stringify({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') })));
});
request.on('error', (error) => process.stdout.write(JSON.stringify({ status: 0, body: String(error.code ?? error.message) })));
if (body) request.write(body);
request.end();
`;

/** One request on the control plane's admin socket, from inside its container: `{status, result, error}`. */
async function admin(h, method, requestPath, body) {
  const run = await h.docker(
    [
      'exec',
      h.CONTROL,
      'node',
      '-e',
      ADMIN_SCRIPT,
      method,
      requestPath,
      body === undefined ? '' : JSON.stringify(body),
    ],
    { timeoutMs: 10 * 60_000 },
  );
  let answer;
  try {
    answer = JSON.parse(run.stdout);
  } catch {
    return { status: 0, error: { message: `no answer: ${run.stderr.trim().slice(0, 200)}` } };
  }
  let parsed = {};
  try {
    parsed = JSON.parse(answer.body);
  } catch {
    // an answer that is not JSON is reported by its status alone
  }
  return { status: answer.status, result: parsed.result, error: parsed.error };
}

/** Prepares a durable model change and drains the unit until it is idle; the operation is ready to execute. */
async function prepareAndDrain(h, account, model) {
  const view = await h.show(account);
  const operation = `/v1/accounts/${account}/provider-operations/${randomUUID()}`;
  const prepared = await admin(h, 'PUT', operation, {
    model,
    expectedRevision: view.providerRevision,
    accountCreatedAt: view.createdAt,
  });
  h.expect(
    prepared.status === 200,
    `prepare answered ${prepared.status}: ${prepared.error?.message}`,
  );
  await waitFor(
    h,
    `the unit of ${account} to be idle`,
    async () => (await admin(h, 'POST', `${operation}/drain`, {})).result?.state === 'idle',
    { timeoutMs: 120_000, everyMs: 1000 },
  );
  return operation;
}

/** An attached probe that keeps printing until its container is gone; `lines` fills as it prints. */
function observe(h, container, args) {
  const child = spawn(
    'docker',
    [
      ...['exec', '-i', '-u', '65534', container, 'node', '--input-type=module', '-'],
      'probe',
      'observe',
      JSON.stringify(args),
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  h.state.children.push(child);
  child.stdin.on('error', () => undefined);
  child.stdin.end(readFileSync(SCRIPT_PATH, 'utf8'));
  const lines = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      try {
        lines.push(JSON.parse(line));
      } catch {
        // not one of the probe's lines
      }
    }
  });
  return { child, lines, ended: new Promise((resolve) => child.once('close', resolve)) };
}

/** Sets `kernel.yama.ptrace_scope` to 0 when that is needed and possible; returns how to put it back. */
function relaxPtraceScope(h) {
  const file = '/proc/sys/kernel/yama/ptrace_scope';
  if (
    h.VM_RUNTIME ||
    process.platform !== 'linux' ||
    process.getuid?.() !== 0 ||
    !existsSync(file)
  ) {
    return undefined;
  }
  const before = readFileSync(file, 'utf8').trim();
  if (before === '0') return undefined;
  writeFileSync(file, '0');
  const undo = () => writeFileSync(file, before);
  h.state.undo.push(undo);
  return { before, undo };
}

const MODELS = {
  two: 'fixture-model-two',
  three: 'fixture-model-three',
  four: 'fixture-model-four',
  five: 'fixture-model-five',
  slow: 'slow-12000ms-candidate',
  reject: 'reject-this-model',
  last: 'fixture-model-last',
};

// ---- scenarios 1 to 5 ---------------------------------------------------------------------------

async function liveChangeSection(h) {
  const { check, expect, state } = h;
  h.heading('Live model change: drain, the unit stops itself, rollback');
  if (!state.fixtureReachable) {
    await check('live change: scenarios 1 to 5 need the model fixture', async () => ({
      skip: 'this engine isolates its bridges from each other, so units cannot reach the fixture (Docker 29 or newer runs these checks)',
    }));
    return;
  }
  state.originalUnitImage ??= (
    await h.dockerOk(['image', 'inspect', '--format', '{{.Id}}', h.UNIT_TAG])
  ).trim();
  const ctx = { token: `KEEP-${h.RUN}`, marker: `live-${h.RUN}` };
  state.events = collectEvents(h);

  await check(
    'live change 1: erin runs a managed unit; a conversation, a file and the access code are the baseline for the change',
    async () => {
      await h.addAccount('erin');
      const generation = await generationOf(h, 'erin');
      expect(
        generation !== undefined,
        'the unit has no generation: the host did not start a managed unit',
      );
      expectTurn(h, await turn(h, 'erin', `Remember ${ctx.token}`), 'erin');
      const wrote = await h.onVolume('erin', `printf %s '${ctx.marker}' > /s/live-marker`);
      expect(wrote.code === 0, `cannot write the marker: ${wrote.stderr.trim()}`);
      ctx.code = await h.accessCode('erin');
      ctx.recordsBefore = await volumeFilesWith(h, 'erin', 'sessions', ctx.token);
      return `generation ${generation.slice(0, 8)}; ${ctx.recordsBefore.length} saved conversation file(s) hold the token before the change`;
    },
  );

  await check(
    'live change 1: an idle unit drains and stops itself (exit 0, no engine kill) and returns on the new model with its conversation, file and access code; no key in any audit line, output or log',
    async () => {
      const before = await facts(h, 'erin');
      const calls = state.fixtureLog.length;
      const result = await h.cliLong(['set-provider', 'erin', '--model', MODELS.two, '--json']);
      expect(
        result.code === 0,
        `set-provider exit ${result.code}: ${(result.stderr || result.stdout).trim().slice(0, 400)}`,
      );
      const after = await facts(h, 'erin');
      expect(after.model === MODELS.two, `the model is ${after.model}`);
      expect(
        after.id !== before.id && after.generation !== before.generation,
        'the unit was not replaced',
      );
      expect(
        after.view.runtime.state === 'running' && after.view.runtime.healthy === true,
        `the unit is ${after.view.runtime.state}`,
      );
      expect((await h.accessCode('erin')) === ctx.code, 'the access code changed');
      expect(
        (await h.readVolumeFile('erin', 'live-marker')) === ctx.marker,
        'the file of the volume changed',
      );
      const records = await volumeFilesWith(h, 'erin', 'sessions', ctx.token);
      expect(records.length > 0, 'no saved conversation holds the token after the change');
      expectTurn(h, await turn(h, 'erin', 'Say hello again'), 'erin');
      const seen = fixtureCalls(h, 'erin', calls).map((call) => call.model);
      expect(seen.at(-1) === MODELS.two, `the next turn went to ${seen.at(-1)}, not ${MODELS.two}`);

      const end = endOf(await eventsOf(h, before.id));
      expect(end.die?.exitCode === '0', `the unit's container ended with ${end.die?.exitCode}`);
      expect(end.kills.length === 0, `the engine signalled the unit ${end.kills.length} time(s)`);
      // The unit exits within a quiet interval of the helper hanging up. On the vm backend a guest that
      // powers off as the unit exits can take the exec's status with it (1, or 137); the host never counts
      // that as success, it looks at the container, and the unit's own exit status and the missing engine
      // kill are what is asserted above. A container keeps the status.
      const kept = h.VM_RUNTIME ? ['0', '1', '137'] : ['0'];
      expect(
        kept.includes(end.helper?.exitCode),
        `the stop's helper exited with ${end.helper?.exitCode}`,
      );
      expect(Math.abs(end.gapMs) <= 3000, `the unit ended ${end.gapMs} ms after the helper`);

      const keyText = await h.stateFile('maintenance-key.json');
      const audit = await h.stateFile('audit.log');
      const leaks = h.findSecrets(
        {
          'the audit log': audit,
          'the output': result.stdout + result.stderr,
          'the control plane log': await containerLog(h, h.CONTROL),
          'the unit log': await containerLog(h, h.unitName('erin')),
        },
        { ...state.keys, 'the maintenance signing key': JSON.parse(keyText).privateKey },
      );
      expect(leaks.length === 0, leaks.join('; '));
      const commands = audit
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.account === 'erin')
        .map((entry) => `${entry.command}:${entry.result}`);
      expect(
        commands.includes('execute-provider-operation:ok'),
        `the audit log has no executed operation: ${commands.slice(-6).join(', ')}`,
      );
      return `model ${MODELS.two} on a new container; exit status ${end.die.exitCode}, the stop's helper ${end.helper.exitCode} after ${Math.round(end.helperMs ?? -1)} ms, the unit ended ${Math.round(end.gapMs)} ms after it, no engine kill; conversation, file and access code kept`;
    },
  );

  await check(
    'live change 2: a turn the fixture holds keeps the unit busy (exit 7, the same container, still serving and taking turns); when it ends the same command succeeds',
    async () => {
      const before = await facts(h, 'erin');
      const calls = state.fixtureLog.length;
      await signIn(h, 'erin');
      const held = h.socket('erin', {
        prompt: `Think slowly slow-45000ms ${h.RUN}`,
        timeoutMs: 120_000,
      });
      held.catch(() => undefined);
      await waitFor(h, 'the fixture to receive the held turn', () =>
        fixtureCalls(h, 'erin', calls).some((call) => call.slow >= 45_000),
      );
      const refused = await h.cli(['set-provider', 'erin', '--model', MODELS.three, '--wait', '0']);
      expect(
        refused.code === 7 && /work in flight/u.test(refused.stderr),
        `exit ${refused.code}: ${(refused.stderr || refused.stdout).trim().slice(0, 300)}`,
      );
      const during = await facts(h, 'erin');
      expect(
        during.id === before.id && during.generation === before.generation,
        'the unit was replaced',
      );
      expect(during.model === MODELS.two, `the model is ${during.model}`);
      expect((await h.viaProxy('erin', {})).status === 200, 'the unit stopped serving');
      expectTurn(h, await turn(h, 'erin', 'A short turn beside the held one'), 'erin');
      const finished = await held;
      expectTurn(h, finished, 'erin');
      const retried = await h.cliLong(['set-provider', 'erin', '--model', MODELS.three, '--json']);
      expect(
        retried.code === 0,
        `the retry: exit ${retried.code}: ${(retried.stderr || retried.stdout).trim().slice(0, 300)}`,
      );
      expect((await facts(h, 'erin')).model === MODELS.three, 'the retry did not change the model');
      const end = endOf(await eventsOf(h, before.id));
      expect(
        end.helperExits.includes('2'),
        `no helper exited 2 (busy): ${end.helperExits.join(',')}; the last exec events: ${end.execRaw.join(' ')}`,
      );
      expect(
        end.die?.exitCode === '0' && end.kills.length === 0,
        'the retry did not stop the unit cleanly',
      );
      return 'exit 7 while the held turn ran (the helper exited 2); the same container served and took a new turn; the held turn completed; the retry succeeded (idle) and stopped the unit with exit 0';
    },
  );

  await check(
    'live change 2: a turn parked on an owner approval keeps the unit busy until it is resolved',
    async () => ({
      skip: 'no tool of the personal agent raises an owner approval without page state (a held browser submission) that the model fixture cannot script; the permit it holds is the one the held turn above takes',
    }),
  );

  await check(
    'live change 4: a candidate that fails its inference check after the unit stopped rolls back once; the previous unit runs again with its data',
    async () => {
      const before = await facts(h, 'erin');
      const operation = await prepareAndDrain(h, 'erin', MODELS.reject);
      const done = await admin(h, 'POST', `${operation}/execute`, {});
      expect(
        done.status === 200 && done.result?.status === 'rolled_back',
        `execute: ${done.status} ${JSON.stringify(done.result ?? done.error).slice(0, 300)}`,
      );
      const again = await admin(h, 'GET', operation);
      expect(
        again.result?.status === 'rolled_back',
        `the receipt is read back as ${again.result?.status}`,
      );
      const replay = await admin(h, 'POST', `${operation}/execute`, {});
      expect(
        replay.result?.status === 'rolled_back',
        `a second execute answered ${replay.result?.status ?? replay.error?.code}`,
      );
      const after = await facts(h, 'erin');
      expect(after.model === MODELS.three, `the model is ${after.model}`);
      expect(
        after.view.runtime.state === 'running' && after.view.runtime.healthy === true,
        'the previous unit does not run',
      );
      expect(
        after.id !== before.id,
        'the previous unit was never stopped, so nothing was rolled back',
      );
      expect((await h.accessCode('erin')) === ctx.code, 'the access code changed');
      expect(
        (await h.readVolumeFile('erin', 'live-marker')) === ctx.marker,
        'the file of the volume changed',
      );
      expectTurn(h, await turn(h, 'erin', 'Still here?'), 'erin');
      const end = endOf(await eventsOf(h, before.id));
      expect(
        end.die?.exitCode === '0' && end.kills.length === 0,
        `the unit ended with ${end.die?.exitCode}`,
      );
      return `receipt rolled_back (${done.result.reason}), read back and replayed unchanged; model ${after.model}; the unit stopped itself (exit 0) and runs again, healthy, with its file and access code`;
    },
  );

  await check(
    'live change 4: a stop that fails after the listeners closed ends the unit (exit 1) and the host restarts it from the recorded configuration, one outcome',
    async () => {
      const before = await facts(h, 'erin');
      const unit = h.unitName('erin');
      const broke = await h.docker([
        'exec',
        unit,
        'sh',
        '-c',
        'mkdir -m 000 /home/node/.personal/pah-unreadable',
      ]);
      expect(broke.code === 0, `cannot make the unreadable directory: ${broke.stderr.trim()}`);
      try {
        const operation = await prepareAndDrain(h, 'erin', MODELS.four);
        const auditStart = (await h.stateFile('audit.log')).length;
        const executedAt = Date.now();
        const done = await admin(h, 'POST', `${operation}/execute`, {});
        const answeredAfter = Date.now() - executedAt;
        expect(
          done.status === 200 && done.result?.status === 'rolled_back',
          `execute: ${done.status} ${JSON.stringify(done.result ?? done.error).slice(0, 300)}`,
        );
        const after = await facts(h, 'erin');
        expect(after.model === MODELS.three, `the model is ${after.model}`);
        const events = await eventsOf(h, before.id);
        const restarted =
          after.id !== before.id &&
          after.view.runtime.state === 'running' &&
          after.view.runtime.healthy === true;
        // The container has gone. Only the host's audit should be needed to identify the failure.
        const recorded = (await h.stateFile('audit.log'))
          .slice(auditStart)
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .some((entry) => entry.account === 'erin' && entry.command === 'unit-stop' &&
            entry.result === 'failed' && entry.reason === 'Stop failed at state');
        expect(recorded, 'the host did not record the failed state flush');
        expect(
          restarted,
          `the unit was not restarted: it is ${after.view.runtime.state}, ${after.view.runtime.healthy === true ? 'healthy' : 'not healthy'}, in ${after.id === before.id ? 'the same container' : 'a new container'}; execute answered after ${answeredAfter} ms; ${timelineOf(events, executedAt)}`,
        );
        const end = endOf(events);
        expect(end.die?.exitCode === '1', `the unit ended with ${end.die?.exitCode}, not 1`);
        expect(
          end.helperExits.includes('44'),
          `no helper exited 44 (state): ${end.helperExits.join(',')}`,
        );
        return `the stop failed on the state directory, the unit ended with exit 1 (the helper exited 44 and the host recorded the state failure) and was started again from the recorded configuration: receipt rolled_back, model ${after.model}; execute answered after ${answeredAfter} ms; ${timelineOf(events, executedAt)}`;
      } finally {
        const cleaned = await h.ownerOnVolume(
          'erin',
          'chmod 700 /s/pah-unreadable && rmdir /s/pah-unreadable',
        );
        expect(
          cleaned.code === 0,
          `cannot remove the unreadable directory: ${cleaned.stderr.trim()}`,
        );
      }
    },
  );

  await check(
    'live change 5: the host is killed after `running` was recorded, with the previous unit stopped and the candidate not started; restarted, it converges to rolled_back with the previous unit running and no inference check left',
    async () => {
      const before = await facts(h, 'erin');
      const unit = h.unitName('erin');
      const operation = await prepareAndDrain(h, 'erin', MODELS.slow);
      const id = operation.split('/').at(-1);
      const executing = admin(h, 'POST', `${operation}/execute`, {});
      let answered;
      executing.then(
        (answer) => {
          answered = answer;
        },
        () => undefined,
      );
      const seen = { status: undefined, up: undefined };
      await waitFor(
        h,
        () =>
          `the operation to run with the previous unit stopped (it was ${seen.status}, the unit ${seen.up === '' ? 'stopped' : 'running'}; execute ${answered === undefined ? 'had not answered' : `answered ${answered.status} ${JSON.stringify(answered.result ?? answered.error).slice(0, 200)}`})`,
        async () => {
          const store = JSON.parse(await h.stateFile('accounts.json').catch(() => '{}'));
          const entry = (store.providerOperations ?? []).find((one) => one.operationId === id);
          seen.status = entry?.status;
          seen.up = (await h.docker(['ps', '-q', '--filter', `name=^${unit}$`])).stdout.trim();
          return seen.status === 'running' && seen.up === '';
        },
        { timeoutMs: 120_000, everyMs: 150 },
      );
      await h.docker(['kill', h.CONTROL]);
      await executing;
      await sleep(3000);
      const running = (
        await h.docker(['inspect', '--format', '{{.State.Running}}', h.CONTROL])
      ).stdout.trim();
      if (running !== 'true') await h.dockerOk(['start', h.CONTROL]);
      await waitFor(
        h,
        'the control plane to answer again',
        async () => (await h.cli(['status'])).code === 0,
        {
          timeoutMs: 180_000,
          everyMs: 2000,
        },
      );
      const receipt = await waitFor(
        h,
        'the interrupted operation to reach an outcome',
        async () => {
          const answer = await admin(h, 'GET', operation);
          return ['rolled_back', 'committed', 'cancelled'].includes(answer.result?.status)
            ? answer
            : undefined;
        },
        { timeoutMs: 240_000, everyMs: 3000 },
      );
      expect(receipt.result.status === 'rolled_back', `the outcome is ${receipt.result.status}`);
      const after = await waitFor(
        h,
        'the previous unit to run again',
        async () => {
          const seen = await facts(h, 'erin');
          return seen.view.runtime.state === 'running' && seen.view.runtime.healthy === true
            ? seen
            : undefined;
        },
        { timeoutMs: 120_000, everyMs: 2000 },
      );
      expect(after.model === MODELS.three, `the model is ${after.model}`);
      expect(after.id !== before.id, 'the previous unit was not started again');
      const probes = (
        await h.dockerOk([
          'ps',
          '-a',
          '-q',
          '--filter',
          'label=robota.personal-agent-host.kind=provider-probe',
        ])
      ).trim();
      expect(probes === '', 'an inference check container is left behind');
      const again = await admin(h, 'GET', operation);
      expect(again.result?.status === 'rolled_back', 'the outcome changed on a second read');
      expect((await h.accessCode('erin')) === ctx.code, 'the access code changed');
      expect(
        (await h.readVolumeFile('erin', 'live-marker')) === ctx.marker,
        'the file of the volume changed',
      );
      expectTurn(h, await turn(h, 'erin', 'Back after the crash'), 'erin');
      return `the host was killed with the operation running and the unit stopped; after its restart: receipt rolled_back (read twice), model ${after.model}, the unit healthy on a new container, no inference check left, file and access code kept`;
    },
  );

  await check(
    'live change 1 (control for the checks above): after the failures the same change still succeeds, so the failures were the cause and the unit can be changed',
    async () => {
      const result = await h.cliLong(['set-provider', 'erin', '--model', MODELS.last, '--json']);
      expect(
        result.code === 0,
        `set-provider exit ${result.code}: ${(result.stderr || result.stdout).trim().slice(0, 300)}`,
      );
      expect((await facts(h, 'erin')).model === MODELS.last, 'the model did not change');
      return `model ${MODELS.last}`;
    },
  );

  await attackerSection(h);
  await unprotectedSection(h);
  state.events.stop();
  // The accounts of the sections after this one (and of the operations checks) are the install's own.
  await h.cli(['delete', 'erin', '--confirm', 'erin']).catch(() => undefined);
}

// ---- scenario 3 -----------------------------------------------------------------------------------

async function attackerSection(h) {
  const { check, expect, state } = h;
  const account = 'frank';
  const unit = () => h.unitName(account);
  const inUnit = (name, args, user) =>
    h.probe(h.where.exec(unit(), user), name, args, { script: SCRIPT_PATH });
  const ctx = { requests: {} };
  // Ptrace of a process that is not a descendant is refused by the host's own setting where it is on, which
  // would explain every refusal below, so it is off for this section (and put back).
  const relaxed = relaxPtraceScope(h);

  await check(
    'attacker: frank runs a managed unit; its agent runs from the execute-only Node and its own files are closed to its user',
    async () => {
      await h.addAccount(account);
      const found = await inUnit('agent', {});
      expect(found.agents.length === 1, `${found.agents.length} agent processes`);
      const [agent] = found.agents;
      expect(agent.program === '/opt/personal-agent-node', `the agent runs from ${agent.program}`);
      expect(
        found.uid !== 0 && agent.environUid === 0 && agent.memUid === 0,
        `environ owner ${agent.environUid}, mem owner ${agent.memUid} (the protection's self-check needs root)`,
      );
      ctx.agent = agent.pid;
      ctx.generation = await generationOf(h, account);
      ctx.key = maintenanceKeyOf(await h.stateFile('maintenance-key.json'));
      return `agent pid ${agent.pid} from ${agent.program}, owned files of /proc/<pid> belong to root; the probe runs as uid ${found.uid}`;
    },
  );

  await check(
    'browser: the agent’s Chromium starts under the execute-only Node (Playwright, a profile in the state volume) and renders a page',
    async () => {
      const code = [
        "const { chromium } = require('playwright');",
        '(async () => {',
        "  const context = await chromium.launchPersistentContext('/home/node/.personal/pah-profile', { headless: true, executablePath: process.env.PERSONAL_AGENT_CHROMIUM });",
        '  const page = context.pages()[0] ?? (await context.newPage());',
        "  await page.setContent('<p>browser-ok</p>');",
        "  console.log(await page.textContent('p'), process.execPath);",
        '  await context.close();',
        '})().catch((error) => { console.error(error.message); process.exit(1); });',
      ].join('\n');
      const run = await h.docker(
        ['exec', '-w', '/opt/personal-agent', unit(), '/opt/personal-agent-node', '-e', code],
        { timeoutMs: 180_000 },
      );
      expect(
        run.code === 0 && run.stdout.includes('browser-ok'),
        `exit ${run.code}: ${(run.stderr || run.stdout).trim().slice(0, 400)}`,
      );
      return `Chromium started and rendered a page under ${run.stdout.trim().split(' ').at(-1)}`;
    },
  );

  await check(
    'attacker: what the unit’s user reads of an ordinary Node (control) it cannot read of the agent: environment, maps and memory',
    async () => {
      const victim = await inUnit('victim', {});
      const control = await inUnit('reads', { pid: victim.pid, needles: [victim.secret] });
      expect(
        control.environ.ok &&
          control.environ.found[0] &&
          control.maps.ok &&
          control.mem.ok &&
          control.mem.found[0],
        `the control could not read the victim: ${JSON.stringify(control).slice(0, 300)}`,
      );
      const against = await inUnit('reads', {
        pid: ctx.agent,
        needles: [state.keys[account], ctx.generation],
      });
      for (const part of ['environ', 'maps', 'mem']) {
        expect(
          !against[part].ok && against[part].code === 'EACCES',
          `the agent's ${part}: ${JSON.stringify(against[part])}, not EACCES`,
        );
      }
      ctx.victim = victim.pid;
      return `control: environment, maps and memory of an ordinary Node read, its secret found in both; agent: ${['environ', 'maps', 'mem'].map((part) => `${part} ${against[part].code}`).join(', ')}`;
    },
  );

  await check(
    'attacker: ptrace and pidfd_getfd succeed on an ordinary Node (control) and are refused on the agent',
    async () => {
      const run = async (pid) => {
        const out = await h.docker(['exec', '-i', unit(), 'perl', '-', String(pid)], {
          input: PERL_SYSCALLS,
          timeoutMs: 60_000,
        });
        expect(
          out.stdout.trim() !== '',
          `perl gave no answer (exit ${out.code}): ${out.stderr.trim().slice(0, 200)}`,
        );
        return JSON.parse(out.stdout.trim().split('\n').pop());
      };
      const victim = await inUnit('victim', {});
      const control = await run(victim.pid);
      // Each syscall counts only where the control could make it: an engine's own filter can refuse one
      // to every process of the unit, which would explain a refusal of the agent too.
      const shown = {
        ptrace: control.ptrace === 'attached',
        pidfd_getfd: String(control.pidfd).startsWith('got fd'),
      };
      if (!shown.ptrace && !shown.pidfd_getfd) {
        return {
          skip: `the control was refused too (ptrace ${control.ptrace}, pidfd_getfd ${control.pidfd}), so a refusal of the agent would show nothing here`,
        };
      }
      const against = await run(ctx.agent);
      const lines = [];
      for (const [name, field] of [
        ['ptrace', 'ptrace'],
        ['pidfd_getfd', 'pidfd'],
      ]) {
        if (shown[name]) {
          expect(against[field] === 'EPERM', `${name} on the agent: ${against[field]}`);
          lines.push(`${name}: control ${control[field]}, agent ${against[field]}`);
        } else {
          lines.push(
            `${name}: not shown here, the control was refused too (${control[field]}) by the engine's own filter`,
          );
        }
      }
      const alive = await inUnit('agent', {});
      expect(alive.agents.length === 1, 'the agent is gone');
      return `${lines.join('; ')}${relaxed ? ` (ptrace_scope was ${relaxed.before}, set to 0 for the run)` : ''}`;
    },
  );

  await check(
    'attacker: port 7362 cannot be taken from the agent with any bind flavour (a free port takes every one, the control), and the agent answers on it',
    async () => {
      const binds = await inUnit('binds', { port: 7362, freePort: 7399 });
      const lines = [];
      for (const [name, result] of Object.entries(binds)) {
        expect(
          result.control === 'bound',
          `the control could not bind a free port (${name}): ${result.control}`,
        );
        expect(result.target === 'EADDRINUSE', `${name} on 7362 gave ${result.target}`);
        lines.push(`${name}: ${result.target}`);
      }
      const [answer] = await inUnit('send', { requests: ['not a request'] });
      expect(answer === '{"status":"denied"}', `the port answered ${answer}`);
      const [asHelper] = await inUnit('send', { requests: ['not a request'] }, '65534');
      expect(asHelper === '{"status":"denied"}', `the helper's user got ${asHelper}`);
      return `${lines.join('; ')}; the agent answers denied to the unit's user and to uid 65534 (the helper's)`;
    },
  );

  const request = (action, extra = {}, key = ctx.key) =>
    JSON.stringify(
      signedRequest(key, {
        action,
        accountId: account,
        generation: ctx.generation,
        operationId: randomUUID(),
        nonce: randomUUID(),
        expiresAt: Date.now() + 60_000,
        leaseMs: action === 'quiesce' ? 20_000 : 0,
        ...extra,
      }),
    );

  await check(
    'attacker: an unsigned, forged, replayed, expired, far-future, extended or wrong-generation request is denied; a valid one, the control, is answered',
    async () => {
      const other = generateKeyPairSync('ed25519').privateKey;
      const valid = request('resume');
      const unsignedBody = { ...JSON.parse(request('resume')), signature: 'A'.repeat(86) };
      const cases = [
        ['valid (the control)', valid, '{"status":"released"}'],
        ['replay of the valid one', valid, '{"status":"denied"}'],
        ['unsigned', JSON.stringify(unsignedBody), '{"status":"denied"}'],
        ['signed by another key (resume)', request('resume', {}, other), '{"status":"denied"}'],
        ['signed by another key (quiesce)', request('quiesce', {}, other), '{"status":"denied"}'],
        ['signed by another key (stop)', request('stop', {}, other), '{"status":"denied"}'],
        [
          'another generation, rightly signed',
          request('resume', { generation: randomUUID() }),
          '{"status":"denied"}',
        ],
        [
          'expired, rightly signed',
          request('resume', { expiresAt: Date.now() - 1000 }),
          '{"status":"denied"}',
        ],
        [
          'five minutes ahead and more, rightly signed',
          request('resume', { expiresAt: Date.now() + 400_000 }),
          '{"status":"denied"}',
        ],
        [
          'an extra field',
          JSON.stringify({ ...JSON.parse(request('resume')), admin: true }),
          '{"status":"denied"}',
        ],
        ['not JSON', '{"action":"stop"', '{"status":"denied"}'],
      ];
      const answers = await inUnit('send', { requests: cases.map(([, body]) => body) });
      const lines = [];
      cases.forEach(([name, , expected], index) => {
        expect(answers[index] === expected, `${name}: ${answers[index]}, expected ${expected}`);
        lines.push(`${name} ${JSON.parse(answers[index]).status}`);
      });
      return lines.join('; ');
    },
  );

  await check(
    'attacker: the denied requests changed nothing (a turn is still admitted); a valid quiesce, the control, closes admission and a valid resume reopens it',
    async () => {
      if (!state.fixtureReachable) return { skip: 'the model fixture is not reachable' };
      expectTurn(h, await turn(h, account, 'After the forged requests'), account);
      const operation = randomUUID();
      // The unit may still be settling the turn above; the host asks again on busy, with a new nonce.
      let closed = '';
      for (let tries = 0; tries < 20 && closed !== '{"status":"idle"}'; tries += 1) {
        [closed] = await inUnit('send', {
          requests: [request('quiesce', { operationId: operation })],
        });
        if (closed !== '{"status":"idle"}') await sleep(1000);
      }
      expect(closed === '{"status":"idle"}', `the valid quiesce answered ${closed}`);
      const refused = await turn(h, account, 'While paused', 15_000);
      expect(
        refused.complete === undefined,
        'a turn was admitted while the unit was quiesced (the control)',
      );
      const [open] = await inUnit('send', {
        requests: [request('resume', { operationId: operation })],
      });
      expect(open === '{"status":"released"}', `the valid resume answered ${open}`);
      expectTurn(h, await turn(h, account, 'After the resume'), account);
      return 'turns completed after the forged requests; the valid quiesce answered idle and a turn was refused; the valid resume reopened it';
    },
  );

  await check(
    'attacker: a detached process that writes in a loop (watched from another user) is gone long before the unit exits after a model change; it was alive and writing before',
    async () => {
      const file = '/home/node/.personal/pah-survivor.log';
      const survivor = await inUnit('survivor', { file });
      const first = await inUnit('survivorLog', { file, pid: survivor.pid });
      await sleep(400);
      const second = await inUnit('survivorLog', { file, pid: survivor.pid });
      expect(
        first.alive && second.lines > first.lines + 10,
        `the control: ${first.lines} then ${second.lines} lines, alive ${second.alive}`,
      );
      const watch = observe(h, unit(), { survivor: survivor.pid, agent: ctx.agent });
      await waitFor(h, 'the observer to start', () => watch.lines.some((line) => line.ready));
      await waitFor(
        h,
        'the observer to see the survivor',
        () => watch.lines.some((line) => line.survivor === 'alive'),
        { timeoutMs: 20_000, everyMs: 100 },
      );
      const before = await facts(h, account);
      const result = await h.cliLong(['set-provider', account, '--model', MODELS.two, '--json']);
      expect(
        result.code === 0,
        `set-provider exit ${result.code}: ${(result.stderr || result.stdout).trim().slice(0, 300)}`,
      );
      await Promise.race([watch.ended, sleep(15_000)]);
      const seen = survivalOf(watch.lines);
      expect(
        seen.goneAt !== undefined,
        `the observer never saw the survivor gone (${seen.looks} looks)`,
      );
      expect(seen.aliveLooks > 5, `the survivor was seen alive only ${seen.aliveLooks} times`);
      expect(
        seen.goneBeforeEndMs >= 200,
        `the survivor was gone only ${Math.round(seen.goneBeforeEndMs)} ms before the unit ended: it was not cleared before the checkpoint`,
      );
      // The plan's claim itself: the loop's last write precedes the unit's checkpoint. The checkpoint, the
      // flush and the last idle look (a quiet interval of 250 ms) all come after the clearing and before
      // the unit exits, so a last write earlier than the unit's end by that much precedes them.
      const end = endOf(await eventsOf(h, before.id));
      expect(end.die !== undefined, 'the end of the unit was not seen');
      const log = await h.onVolume(
        account,
        'tail -n 1 /s/pah-survivor.log; wc -l < /s/pah-survivor.log',
      );
      const last = lastStamp(log.stdout);
      expect(
        last !== undefined,
        `the survivor's log has no last write: ${log.stdout.slice(0, 100)}`,
      );
      expect(
        last < end.die.ms - 200,
        `the survivor wrote ${Math.round(end.die.ms - last)} ms before the unit ended, not 200 ms or more`,
      );
      const lines = log.stdout.trim().split('\n').at(-1);
      return `alive for ${seen.aliveLooks} looks, ${lines} lines written; its last write was ${Math.round(end.die.ms - last)} ms before the unit ended and it was gone ${Math.round(seen.goneBeforeEndMs)} ms before the unit's last look (the unit waits at least one quiet interval of 250 ms after clearing, so only a cleared process is gone this early)`;
    },
  );

  relaxed?.undo();
  await h.cli(['delete', account, '--confirm', account]).catch(() => undefined);
}

/** A unit started from an ordinary Node answers `unsupported`, and the host refuses it a live change; nothing stops. */
async function unprotectedSection(h) {
  const { check, expect, state } = h;
  const account = 'gina';
  await check(
    'unprotected: a unit started from an ordinary Node is refused a live change (exit 8, the helper exits 3), keeps running, and a protected image makes the same change work (the control)',
    async () => {
      const plain = await h.rebuildUnitImage([
        'USER root',
        "RUN sed -i 's#^agent_node=/opt/personal-agent-node$#agent_node=/usr/local/bin/node#' /usr/local/bin/personal-agent-entrypoint \\",
        " && grep -q '^agent_node=/usr/local/bin/node$' /usr/local/bin/personal-agent-entrypoint",
        'USER node',
      ]);
      await h.addAccount(account);
      expect(
        (await h.show(account)).imageId === plain,
        'gina does not run the ordinary-Node image',
      );
      const found = await h.probe(
        h.where.exec(h.unitName(account)),
        'agent',
        {},
        { script: SCRIPT_PATH },
      );
      expect(
        found.agents.length === 1 && found.agents[0].environUid !== 0,
        'the agent of the plain image is protected',
      );
      const before = await facts(h, account);
      const refused = await h.cli(['set-provider', account, '--model', MODELS.two, '--wait', '0']);
      expect(
        refused.code === 8 && /does not support live changes/u.test(refused.stderr),
        `exit ${refused.code}: ${(refused.stderr || refused.stdout).trim().slice(0, 300)}`,
      );
      const during = await facts(h, account);
      expect(during.id === before.id && during.model === before.model, 'the unit was touched');
      expect(
        during.view.runtime.state === 'running' && during.view.runtime.healthy === true,
        'the unit stopped',
      );
      const end = endOf(await eventsOf(h, before.id));
      expect(
        end.helperExits.includes('3'),
        `no helper exited 3 (unsupported): ${end.helperExits.join(',')}`,
      );
      expect(end.die === undefined, 'the unit ended');

      await h.dockerOk(['tag', state.originalUnitImage, h.UNIT_TAG]);
      const upgraded = await h.cliLong(['upgrade', account, '--json']);
      expect(
        upgraded.code === 0,
        `upgrade exit ${upgraded.code}: ${(upgraded.stderr || upgraded.stdout).trim().slice(0, 300)}`,
      );
      const done = await h.cliLong(['set-provider', account, '--model', MODELS.two, '--json']);
      expect(
        done.code === 0,
        `the control: exit ${done.code}: ${(done.stderr || done.stdout).trim().slice(0, 300)}`,
      );
      expect(
        (await facts(h, account)).model === MODELS.two,
        'the control did not change the model',
      );
      return 'the unit of the ordinary-Node image: set-provider exit 8 "does not support live changes", the helper exited 3, the container kept running unchanged; after an upgrade to the protected image the same command succeeded';
    },
  );
  await h.cli(['delete', account, '--confirm', account]).catch(() => undefined);
}

// ---- scenario 6 -----------------------------------------------------------------------------------

/** The host just before the drain work: the state an operator upgrades from. */
const BASELINE_COMMIT = '0a7d55441f952f40345211e8c0045a2f2f2acfb5';

async function git(h, args) {
  return h.run('git', ['-c', 'safe.directory=*', '-C', h.state.repoRoot, ...args], {
    timeoutMs: 5 * 60_000,
  });
}

/** Builds the host and unit images of the baseline commit from its sources, under tags of this run. */
async function buildBaseline(h) {
  const commit = process.env.ACCEPTANCE_BASELINE_COMMIT || BASELINE_COMMIT;
  if ((await git(h, ['cat-file', '-e', `${commit}^{commit}`])).code !== 0) {
    await git(h, ['fetch', '--depth', '1', 'origin', commit]);
  }
  const archive = await h.runBytes('git', [
    '-c',
    'safe.directory=*',
    '-C',
    h.state.repoRoot,
    'archive',
    commit,
  ]);
  if (archive.code !== 0) {
    return {
      skip: `commit ${commit} is not in this checkout and could not be fetched: ${archive.stderr.trim().slice(0, 200)}`,
    };
  }
  const directory = mkdtempSync(path.join(os.tmpdir(), 'pah-baseline-'));
  h.state.undo.push(() => rmSync(directory, { recursive: true, force: true }));
  const unpacked = await h.runBytes('tar', ['-x', '-C', directory], { input: archive.stdout });
  h.expect(unpacked.code === 0, `cannot unpack the baseline: ${unpacked.stderr.trim()}`);
  const tags = {
    unit: `personal-agent:baseline-${h.RUN}`,
    host: `personal-agent-host:baseline-${h.RUN}`,
    current: `personal-agent-host:acceptance-current-${h.RUN}`,
  };
  for (const [tag, dockerfile] of [
    [tags.unit, 'docker/personal-agent/Dockerfile'],
    [tags.host, 'docker/personal-agent-host/control-plane/Dockerfile'],
  ]) {
    const built = await h.docker(['build', '-q', '-f', dockerfile, '-t', tag, directory], {
      timeoutMs: 40 * 60_000,
    });
    h.expect(
      built.code === 0,
      `building ${tag} from ${commit} failed: ${built.stderr.trim().slice(-400)}`,
    );
    h.state.builtImages.push(
      (await h.dockerOk(['image', 'inspect', '--format', '{{.Id}}', tag])).trim(),
    );
  }
  return { commit, tags };
}

async function upgradeSection(h) {
  const { check, expect, state } = h;
  h.heading('Upgrade from the host build that predates the drain work, and rollback');
  const account = 'hugo';
  state.originalUnitImage ??= (
    await h.dockerOk(['image', 'inspect', '--format', '{{.Id}}', h.UNIT_TAG])
  ).trim();
  const currentHost = (
    await h.dockerOk(['image', 'inspect', '--format', '{{.Id}}', 'personal-agent-host:local'])
  ).trim();
  let baseline;
  let swapped = false;

  const swap = async (hostImage, unitImage) => {
    swapped = true;
    await h.dockerOk(['tag', hostImage, 'personal-agent-host:local']);
    await h.dockerOk(['tag', unitImage, h.UNIT_TAG]);
    const up = await h.installerContainer(
      'docker compose up -d --no-build --force-recreate control-plane',
    );
    expect(
      up.code === 0,
      `recreating the control plane failed: ${(up.stderr + up.stdout).trim().slice(-300)}`,
    );
    await waitFor(
      h,
      'the control plane to answer',
      async () => (await h.cli(['status'])).code === 0,
      {
        timeoutMs: 240_000,
        everyMs: 3000,
      },
    );
  };
  const toOld = () => swap(baseline.tags.host, baseline.tags.unit);
  const toNew = () => swap(currentHost, state.originalUnitImage);
  const refusedChange = async (model) =>
    h.cli(['set-provider', account, '--model', model, '--wait', '0']);
  const ctx = { marker: `upgrade-${h.RUN}` };

  try {
    await check(
      'upgrade: the baseline host and unit images are built from the baseline commit',
      async () => {
        const built = await buildBaseline(h);
        if (built.skip) return built;
        baseline = built;
        await h.dockerOk(['tag', currentHost, baseline.tags.current]);
        return `commit ${built.commit.slice(0, 10)}: ${built.tags.host} and ${built.tags.unit}`;
      },
    );
    if (baseline === undefined) return;

    await check(
      'upgrade: the baseline host adds hugo; its unit has no generation and serves',
      async () => {
        await toOld();
        await h.addAccount(account);
        const view = await h.show(account);
        const generation = await generationOf(h, account);
        expect(
          view.runtime.state === 'running' && generation === undefined,
          `hugo is ${view.runtime.state}, generation ${generation}`,
        );
        expect((await h.viaProxy(account, {})).status === 200, 'the baseline unit is not served');
        ctx.baselineImage = view.imageId;
        ctx.code = await h.accessCode(account);
        const wrote = await h.onVolume(account, `printf %s '${ctx.marker}' > /s/upgrade-marker`);
        expect(wrote.code === 0, `cannot write the marker: ${wrote.stderr.trim()}`);
        ctx.container = await h.containerId(account);
        return `running on the baseline image ${view.imageId.slice(7, 19)}`;
      },
    );

    await check(
      'upgrade: the new host reads the old store and adopts the old unit untouched; a live change is refused with the documented message and nothing stops',
      async () => {
        await toNew();
        const view = await h.show(account);
        expect(
          view.state === 'active' &&
            view.runtime.state === 'running' &&
            view.runtime.healthy === true,
          `hugo is ${view.state} / ${view.runtime.state}`,
        );
        expect(view.imageId === ctx.baselineImage, 'the record moved off the baseline image');
        expect(
          (await h.containerId(account)) === ctx.container,
          'the new host replaced the old unit',
        );
        expect((await h.accessCode(account)) === ctx.code, 'the access code changed');
        expect(
          (await h.readVolumeFile(account, 'upgrade-marker')) === ctx.marker,
          'the marker changed',
        );
        const refused = await refusedChange(MODELS.two);
        expect(
          refused.code === 8 && /started before this host could drain it/u.test(refused.stderr),
          `exit ${refused.code}: ${(refused.stderr || refused.stdout).trim().slice(0, 300)}`,
        );
        expect((await h.containerId(account)) === ctx.container, 'the refusal touched the unit');
        return 'the old store is read, hugo runs on its recorded baseline image in the same container with its access code and file; set-provider exit 8 "started before this host could drain it"';
      },
    );

    await check(
      'upgrade: suspend and resume gives the old image the new identity but not a channel, so the change is still refused and nothing stops; an upgrade to the current image then makes it work',
      async () => {
        await h.cliJson(['suspend', account]);
        await h.cliJson(['resume', account]);
        const resumed = await facts(h, account);
        expect(resumed.generation !== undefined, 'the resumed unit has no generation');
        const refused = await refusedChange(MODELS.two);
        expect(
          refused.code !== 0 && refused.code !== 7,
          `exit ${refused.code}: ${(refused.stderr || refused.stdout).trim().slice(0, 300)}`,
        );
        expect(
          /did not answer|does not support/u.test(refused.stderr),
          `the refusal reads: ${refused.stderr.trim().slice(0, 300)}`,
        );
        expect((await h.containerId(account)) === resumed.id, 'the refusal touched the unit');
        const upgraded = await h.cliLong(['upgrade', account, '--json']);
        expect(
          upgraded.code === 0,
          `upgrade exit ${upgraded.code}: ${(upgraded.stderr || upgraded.stdout).trim().slice(0, 300)}`,
        );
        const done = await h.cliLong(['set-provider', account, '--model', MODELS.two, '--json']);
        expect(
          done.code === 0,
          `exit ${done.code}: ${(done.stderr || done.stdout).trim().slice(0, 300)}`,
        );
        const after = await facts(h, account);
        expect(
          after.model === MODELS.two && after.view.imageId === state.originalUnitImage,
          `model ${after.model}, image ${after.view.imageId.slice(7, 19)}`,
        );
        expect((await h.accessCode(account)) === ctx.code, 'the access code changed');
        expect(
          (await h.readVolumeFile(account, 'upgrade-marker')) === ctx.marker,
          'the marker changed',
        );
        return `after suspend and resume the baseline image answered nothing (set-provider exit ${refused.code}) and kept running; after upgrade the change succeeded (model ${after.model}), access code and file kept`;
      },
    );

    await check(
      'upgrade: the baseline host reads the store the new host wrote and the unit it started, and starts a unit of the current image without a key',
      async () => {
        const before = await facts(h, account);
        await toOld();
        const seen = await h.show(account);
        expect(
          seen.state === 'active' && seen.provider.model === MODELS.two,
          `hugo is ${seen.state}, model ${seen.provider.model}`,
        );
        expect(
          seen.runtime.state === 'running' && seen.runtime.healthy === true,
          `the unit is ${seen.runtime.state}`,
        );
        expect(
          (await h.containerId(account)) === before.id,
          'the old host replaced the unit the new host started',
        );
        expect((await h.accessCode(account)) === ctx.code, 'the access code changed');
        const health = await h.cli(['health']);
        expect(
          health.code === 0,
          `health exit ${health.code}: ${(health.stdout + health.stderr).trim().slice(0, 300)}`,
        );
        await h.cliJson(['suspend', account]);
        await h.cliJson(['resume', account]);
        const unmanaged = await facts(h, account);
        expect(unmanaged.generation === undefined, 'the old host started a unit with a generation');
        return `the old build lists hugo on model ${seen.provider.model}, healthy, in the container the new host started; health exit 0; after its own suspend and resume the unit runs the current image with no generation`;
      },
    );

    await check(
      'upgrade: back on the new host that unit is refused a live change, suspend and resume brings it under the new identity, and then the change works',
      async () => {
        await toNew();
        const before = await facts(h, account);
        expect(before.view.imageId === state.originalUnitImage, 'hugo is not on the current image');
        const refused = await refusedChange(MODELS.three);
        expect(
          refused.code === 8 && /started before this host could drain it/u.test(refused.stderr),
          `exit ${refused.code}: ${(refused.stderr || refused.stdout).trim().slice(0, 300)}`,
        );
        expect((await h.containerId(account)) === before.id, 'the refusal touched the unit');
        await h.cliJson(['suspend', account]);
        await h.cliJson(['resume', account]);
        const resumed = await facts(h, account);
        expect(resumed.generation !== undefined, 'the resumed unit has no generation');
        const done = await h.cliLong(['set-provider', account, '--model', MODELS.three, '--json']);
        expect(
          done.code === 0,
          `exit ${done.code}: ${(done.stderr || done.stdout).trim().slice(0, 300)}`,
        );
        expect((await facts(h, account)).model === MODELS.three, 'the model did not change');
        expect((await h.accessCode(account)) === ctx.code, 'the access code changed');
        expect(
          (await h.readVolumeFile(account, 'upgrade-marker')) === ctx.marker,
          'the marker changed',
        );
        return 'set-provider exit 8 before, a generation after suspend and resume, then the change succeeded with access code and file kept';
      },
    );
  } finally {
    if (swapped) {
      await toNew().catch((error) => {
        process.stdout.write(`  the control plane was not put back: ${error.message}\n`);
      });
    }
    await h.cli(['delete', account, '--confirm', account]).catch(() => undefined);
    if (baseline !== undefined) {
      for (const tag of Object.values(baseline.tags)) await h.docker(['rmi', tag]);
    }
    await h.dockerOk(['tag', state.originalUnitImage, h.UNIT_TAG]).catch(() => undefined);
  }
}

/** The sections, in order: `only` is `live-change`, `upgrade` or empty for both. */
export async function liveChangeChecks(h, only) {
  if (only === '' || only === 'live-change') await liveChangeSection(h);
  if (only === '' || only === 'upgrade') await upgradeSection(h);
}

if (process.argv[2] === 'probe') await probeMain(process.argv.slice(3));
