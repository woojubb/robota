#!/usr/bin/env node
// Disposable Docker daemon only. The two unit images run unmodified, with a fixture on loopback.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const [oldBasic, basic, oldPersonal, personal] = process.argv.slice(2);
if (!personal)
  throw new Error('Supply legacy-basic relay-basic legacy-personal relay-personal image tags.');
const prefix = 'robota-operations-' + randomBytes(6).toString('hex');
const relaySource = readFileSync(
  new URL('./verify-model-operations-relay.mjs', import.meta.url),
  'utf8',
);
const containers = new Set();
const volumes = new Set();

async function docker(args) {
  try {
    const { stdout } = await run('docker', args, { timeout: 120_000, maxBuffer: 4_000_000 });
    return stdout.trim();
  } catch (error) {
    // The argument list can include synthetic credentials and private API output.
    throw new Error('Docker ' + args[0] + ' failed (' + (error.code ?? error.signal) + ')');
  }
}
async function guest(name, fn, arg) {
  const src =
    'const v=await (' +
    fn.toString() +
    ')(' +
    JSON.stringify(arg ?? null) +
    ');console.log(JSON.stringify(v));';
  return JSON.parse(await docker(['exec', name, 'node', '--input-type=module', '-e', src]));
}
async function until(fn, description) {
  const deadline = Date.now() + 60_000;
  let last;
  while (Date.now() < deadline) {
    try {
      return await fn();
    } catch (error) {
      last = error;
    }
    await sleep(200);
  }
  throw new Error(description + ': ' + last?.message);
}
async function remove(name) {
  await docker(['rm', '-f', '-v', name]);
  containers.delete(name);
}
async function request(name, url, token, method = 'GET', body) {
  return guest(
    name,
    async ({ url, token, method, body }) => {
      const response = await fetch(url, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(40_000),
      });
      const raw = await response.text();
      return {
        status: response.status,
        value: response.headers.get('content-type')?.includes('application/json')
          ? JSON.parse(raw)
          : raw,
      };
    },
    { url, token, method, body },
  );
}
function ok(response, ...statuses) {
  assert(statuses.includes(response.status), 'unexpected HTTP ' + response.status);
  return response.value;
}
async function fixture(kind, suffix) {
  const net = prefix + '-' + suffix,
    app = net + '-app',
    volume = net + '-state';
  const relayKey = randomBytes(32).toString('hex'),
    unitToken = randomBytes(32).toString('hex');
  const rotated = randomBytes(32).toString('hex');
  const probeKey = randomBytes(32).toString('hex');
  await docker(['volume', 'create', volume]);
  volumes.add(volume);
  await docker([
    'run',
    '-d',
    '--name',
    net,
    '--network',
    'none',
    '--platform',
    'linux/amd64',
    '--cap-drop',
    'ALL',
    '--read-only',
    '--security-opt',
    'no-new-privileges',
    '-e',
    'FIXTURE_KEY=' + relayKey,
    '-e',
    'FIXTURE_ROTATED=' + rotated,
    '-e',
    'FIXTURE_PROBE=' + probeKey,
    '--entrypoint',
    'node',
    oldBasic,
    '--input-type=module',
    '-e',
    relaySource,
  ]);
  containers.add(net);
  const isPersonal = kind === 'Personal';
  const state = isPersonal ? '/home/node/.personal' : '/var/lib/robota-agent';
  const session = randomUUID();
  let api, apiToken;
  const audit = async () => ok(await request(net, 'http://127.0.0.1:18988/audit', relayKey), 200);
  async function probe(image) {
    await assert.rejects(
      docker([
        'run',
        '--rm',
        '--network',
        'container:' + net,
        '--platform',
        'linux/amd64',
        '--read-only',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--tmpfs',
        '/tmp',
        '-e',
        'PERSONAL_AGENT_PROVIDER=openai',
        '-e',
        'PERSONAL_AGENT_MODEL=fixture-model',
        '-e',
        'PERSONAL_AGENT_BASE_URL=http://127.0.0.1:18988/v1',
        '-e',
        'PERSONAL_AGENT_API_KEY_ENV=FIXTURE_PROBE',
        '-e',
        'FIXTURE_PROBE=' + probeKey,
        '--entrypoint',
        'personal-agent',
        image,
        'check-provider',
      ]),
    );
  }
  async function start(image, rotate = false) {
    const key = rotate ? rotated : relayKey;
    const common = [
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,size=64m',
      '-v',
      volume + ':' + state,
    ];
    const env = isPersonal
      ? {
          PERSONAL_AGENT_PROVIDER: 'openai',
          PERSONAL_AGENT_MODEL: 'fixture-model',
          PERSONAL_AGENT_BASE_URL: 'http://127.0.0.1:18988/v1',
          PERSONAL_AGENT_API_KEY_ENV: 'FIXTURE_MODEL_KEY',
          FIXTURE_MODEL_KEY: key,
          PERSONAL_AGENT_PUBLIC_URL: 'http://127.0.0.1:7360',
        }
      : {
          ROBOTA_AGENT_PROVIDER: 'openai',
          ROBOTA_AGENT_MODEL: 'fixture-model',
          ROBOTA_AGENT_TOKEN: unitToken,
          ROBOTA_AGENT_BASE_URL: 'http://127.0.0.1:18988/v1',
          ROBOTA_AGENT_BIND: '127.0.0.1',
          ROBOTA_AGENT_API_KEY: key,
          ROBOTA_AGENT_RECIPE_JSON: JSON.stringify({
            knowledge: [{ title: 'fixture', text: 'fixture article' }],
          }),
        };
    await docker([
      'run',
      '-d',
      '--name',
      app,
      '--network',
      'container:' + net,
      '--platform',
      'linux/amd64',
      ...common,
      ...Object.entries(env).flatMap(([k, v]) => ['-e', k + '=' + v]),
      image,
    ]);
    containers.add(app);
    await until(async () => {
      if (isPersonal) {
        const match =
          /HTTP API at (http:\/\/127\.0\.0\.1:[0-9]+) \(bearer printed once\): (\S+)/u.exec(
            await docker(['logs', app]),
          );
        assert(match, 'Personal API readiness');
        [, api, apiToken] = match;
      } else {
        api = 'http://127.0.0.1:7360';
        apiToken = unitToken;
        ok(await request(net, api + '/health', apiToken), 200);
      }
    }, kind + ' image readiness');
  }
  async function stop(force = false) {
    await docker(force ? ['kill', app] : ['stop', '-t', '12', app]);
    await remove(app);
  }
  const sessionUrl = (id) => api + '/v1/sessions/' + id;
  async function turn(marker, runId = randomUUID(), sid = session) {
    if (isPersonal)
      return ok(await request(net, api + '/submit', apiToken, 'POST', { prompt: marker }), 200);
    const base = sessionUrl(sid);
    ok(await request(net, base, apiToken, 'PUT', {}), 200, 201);
    const url = base + '/runs/' + runId;
    ok(await request(net, url, apiToken, 'PUT', { message: marker }), 200, 202);
    return until(async () => {
      const row = ok(await request(net, url, apiToken), 200);
      assert.notEqual(row.status, 'running');
      return row;
    }, 'run completion');
  }
  async function history(marker) {
    if (!isPersonal)
      return ok(await request(net, sessionUrl(session), apiToken), 200).runs.some(
        (row) =>
          row.message === marker &&
          row.response.includes('fixture-reply') &&
          row.status === 'completed',
      );
    return guest(
      app,
      async ({ state, marker }) => {
        const fs = await import('node:fs/promises');
        const { join } = await import('node:path');
        const root = join(state, 'sessions'),
          files = await fs.readdir(root, { recursive: true });
        for (const file of files) {
          const path = join(root, file);
          if (!(await fs.stat(path)).isFile()) continue;
          const text = await fs.readFile(path, 'utf8');
          if (text.includes(marker) && text.includes('fixture-reply')) return true;
        }
        return false;
      },
      { state, marker },
    );
  }
  const access = async () =>
    !isPersonal
      ? null
      : guest(
          app,
          async (dir) => {
            const fs = await import('node:fs/promises');
            const { createHash } = await import('node:crypto');
            const value = await fs.readFile(dir + '/server-access-code', 'utf8');
            const res = await fetch('http://127.0.0.1:7360/__monitor_login', {
              method: 'POST',
              redirect: 'manual',
              body: new URLSearchParams({ code: value.trim() }),
            });
            if (res.status !== 303) throw new Error('login failed');
            const cookie = res.headers
              .getSetCookie()
              .map((v) => v.split(';')[0])
              .join('; ');
            const page = await fetch(
              new URL(res.headers.get('location'), 'http://127.0.0.1:7360'),
              { headers: { cookie } },
            );
            if (page.status !== 200 || !(await page.text()).includes('name="ws-url"'))
              throw new Error('GUI unavailable');
            return createHash('sha256').update(value).digest('hex');
          },
          state,
        );
  async function ledger() {
    return guest(
      app,
      async (dir) => {
        const { DatabaseSync } = await import('node:sqlite');
        const db = new DatabaseSync(dir + '/model-operations/operations.sqlite', {
          readOnly: true,
        });
        try {
          return db
            .prepare('SELECT operationId, status, attempts FROM operations ORDER BY rowid')
            .all();
        } finally {
          db.close();
        }
      },
      state,
    );
  }
  return { kind, start, stop, turn, audit, ledger, access, history, probe };
}

function completed(reply) {
  assert(JSON.stringify(reply).includes('fixture-reply'), 'missing synthetic model reply');
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
async function roundtrip(kind, base, update, suffix) {
  const f = await fixture(kind, suffix);
  const marker = 'fixture-normal retained ' + suffix;
  await f.start(base);
  completed(await f.turn(marker));
  await until(async () => assert(await f.history(marker)), 'baseline persisted history');
  const access = await f.access();
  const original = await f.audit();
  assert.equal(original.length, 1);
  assert.equal(original[0].key, null);
  await f.stop();
  await f.start(update);
  assert(await f.history(marker));
  assert.equal(await f.access(), access);
  const records = [];
  for (const mode of ['normal', 'normal', 'retry', 'tool']) {
    const before = (await f.audit()).length;
    const result = await f.turn('fixture-' + mode, randomUUID(), randomUUID());
    const seen = (await f.audit()).slice(before);
    if (!JSON.stringify(result).includes('fixture-reply')) {
      const states = await f.ledger().then(
        (rows) => rows.map((row) => row.status).join(','),
        () => 'unavailable',
      );
      throw new Error(
        kind +
          ' ' +
          mode +
          ' produced no reply; relay POSTs=' +
          seen.length +
          ', journal states=' +
          states,
      );
    }
    assert.equal(seen.length, mode === 'retry' || mode === 'tool' ? 2 : 1);
    for (const post of seen) assert.match(post.key, uuid);
    if (mode === 'retry') {
      assert.equal(seen[0].key, seen[1].key);
      assert.equal(seen[0].bodyHash, seen[1].bodyHash);
    }
    if (mode === 'tool') {
      assert.notEqual(seen[0].key, seen[1].key);
      assert(!seen[0].followup && seen[1].followup);
    }
    records.push(...seen);
  }
  assert.notEqual(records[0].key, records[1].key);
  if (kind === 'basic') assert.equal(records[0].bodyHash, records[1].bodyHash);
  const beforeRollback = await f.ledger();
  assert.equal(beforeRollback.length, 5);
  assert(beforeRollback.every((row) => row.status === 'completed'));
  for (const row of beforeRollback)
    assert.equal(row.attempts, records.filter((r) => r.key === row.operationId).length);
  await f.stop();
  await f.start(base);
  assert(await f.history(marker));
  assert.equal(await f.access(), access);
  assert.deepEqual(await f.ledger(), beforeRollback);
  completed(await f.turn('fixture-rollback'));
  assert.equal((await f.audit()).at(-1).key, null);
  await f.stop();
  await f.start(update);
  assert(await f.history(marker));
  assert.equal(await f.access(), access);
  assert.deepEqual(await f.ledger(), beforeRollback);
  console.log(
    'PASS ' +
      kind +
      ' legacy update/rollback/re-upgrade retained transcript and ledger; independent turns, byte-identical retry and distinct verified tool continuation reached the relay.',
  );
  return f;
}

async function partial(f, update) {
  const before = (await f.audit()).length;
  await f.turn('fixture-partial');
  assert.equal((await f.audit()).length, before + 1);
  const row = (await f.ledger()).at(-1);
  assert.equal(row.status, 'uncertain');
  assert.equal(row.attempts, 1);
  assert.equal(row.operationId, (await f.audit()).at(-1).key);
  await f.stop();
  await f.start(update, true);
  await f.turn('fixture-after');
  assert.deepEqual((await f.ledger()).at(-1), row);
  assert.equal((await f.audit()).length, before + 1);
  console.log(
    'PASS ' +
      f.kind +
      ' interrupted SSE retained one unresolved operation; reader and subsequent app prompt after restart and authorized credential rotation produced no additional model POST.',
  );
}

async function crash(kind, update, suffix) {
  const f = await fixture(kind, suffix);
  await f.start(update);
  const unfinished = f.turn('fixture-hold').then(
    () => {},
    () => {},
  );
  await until(async () => assert.equal((await f.audit()).length, 1), 'relay observed pending POST');
  const sent = (await f.audit())[0];
  const live = (await f.ledger())[0];
  assert.equal(live.operationId, sent.key);
  assert.equal(live.status, 'dispatched');
  await f.stop(true);
  await f.start(update);
  assert.deepEqual((await f.ledger())[0], live);
  await f.turn('fixture-after');
  assert.equal((await f.audit()).length, 1);
  assert.deepEqual((await f.ledger())[0], live);
  await unfinished;
  console.log(
    'PASS ' +
      kind +
      ' SIGKILL after relay admission retained dispatched receipt and refused automatic or fresh inference on restart.',
  );
}

try {
  const b = await roundtrip('basic', oldBasic, basic, 'basic');
  const p = await roundtrip('Personal', oldPersonal, personal, 'personal');
  const preProbe = await p.audit();
  const saved = await p.ledger();
  await p.probe(personal);
  const check = (await p.audit()).slice(preProbe.length);
  assert.equal(check.length, 1);
  assert.equal(check[0].key, null);
  assert.equal(check[0].probeDeniedBeforeDispatch, true);
  assert.deepEqual(await p.ledger(), saved);
  console.log(
    'PASS separate Personal check-provider used its probe credential once on a 503 and left the conversation ledger intact.',
  );
  const basicIds = new Set((await b.ledger()).map((row) => row.operationId));
  assert((await p.ledger()).every((row) => !basicIds.has(row.operationId)));
  await partial(b, basic);
  completed(await p.turn('fixture-after independent'));
  await partial(p, personal);
  const crashes = await Promise.allSettled([
    crash('basic', basic, 'basic-kill'),
    crash('Personal', personal, 'personal-kill'),
  ]);
  for (const check of crashes) if (check.status === 'rejected') throw check.reason;
} finally {
  for (const name of [...containers].reverse()) await remove(name);
  for (const name of volumes) await docker(['volume', 'rm', name]);
}
