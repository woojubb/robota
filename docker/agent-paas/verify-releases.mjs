#!/usr/bin/env node
// Run against a Linux AMD64 Docker daemon using only resident images and disposable state.
// Required image-tag arguments: legacy-host host legacy-personal new-personal runtime guard proxy.
// Set AGENT_TEST_VM_RUNTIME=kata for VM units. Only synthetic users and a loopback model are used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const [oldHost, host, personal, nextPersonal, runtime, guard, proxy] = process.argv.slice(2);
const baselineOnly = process.env.AGENT_TEST_BASELINE_ONLY === '1';
const testCreation = process.env.AGENT_TEST_CREATION === '1';
const nextRuntimeImage = process.env.AGENT_TEST_NEXT_RUNTIME;
if (!proxy)
  throw new Error('Supply legacy-host host legacy-personal new-personal runtime guard proxy tags');
const lab = `robota-paas-test-${randomBytes(6).toString('hex')}`;
const state = `${lab}-state`;
const root = '/var/lib/personal-agent-host';
const domain = `${lab}.example.test`;
let httpsPort;
let httpPort;
const subnet = `10.${randomInt(150, 195)}.${randomInt(1, 251)}.0/24`;
const synthetic = randomBytes(32).toString('hex');
const projectKey = randomBytes(32).toString('hex');
const provider = { type: 'openai', model: 'fixture-model', baseUrl: 'http://127.0.0.1:18988/v1' };
const account = 'personal';
const hostName = `${lab}-host`;
const proxyName = `${lab}-proxy`;
const resources = { volumes: [], containers: [], installId: undefined };
const ids = {};

function docker(args, input) {
  try {
    return execFileSync('docker', args, {
      encoding: 'utf8',
      input,
      timeout: 180000,
      maxBuffer: 8_000_000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    // Do not print request programs or test credentials embedded in stdin or environment.
    const diagnostic = String(error.stderr || '')
      .replaceAll(synthetic, '[redacted]')
      .replaceAll(projectKey, '[redacted]');
    throw new Error(`docker ${args[0]} failed: ${diagnostic.slice(0, 500)}`, { cause: undefined });
  }
}
function guest(unit, fn, data) {
  const src = `const value=await (${fn.toString()})(${JSON.stringify(data ?? null)}); if(value!==undefined) console.log(JSON.stringify(value));`;
  return JSON.parse(
    docker(['exec', '-i', unit, 'node', '--input-type=module', '-'], src) || 'null',
  );
}
async function until(check, task) {
  let failure;
  for (let i = 0; i < 50; i++) {
    try {
      return await check();
    } catch (error) {
      failure = error;
    }
    await delay(300);
  }
  throw new Error(`${task}: ${failure?.message}`);
}
function socket(path, method, body, project = false, copies = 1) {
  return guest(
    hostName,
    async ({ path, method, body, socketPath, token, copies }) => {
      const { request } = await import('node:http');
      const send = () =>
        new Promise((resolve, reject) => {
          const req = request(
            {
              socketPath,
              path,
              method,
              headers: {
                'content-type': 'application/json',
                ...(token ? { authorization: `Bearer ${token}` } : {}),
              },
            },
            (res) => {
              let text = '';
              res.on('data', (chunk) => (text += chunk));
              res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(text) }));
            },
          );
          req.on('error', reject);
          req.end(body === undefined ? undefined : JSON.stringify(body));
        });
      return copies === 1 ? send() : Promise.all(Array.from({ length: copies }, send));
    },
    {
      path,
      method,
      body,
      socketPath: `${root}/${project ? 'projects/projects.sock' : 'run/admin.sock'}`,
      token: project ? projectKey : undefined,
      copies,
    },
  );
}
function ok(result, ...codes) {
  if (!codes.includes(result.status))
    throw new Error(
      `Expected HTTP ${codes.join('/')} but got ${result.status}: ${JSON.stringify(result.data?.error ?? '')}`,
    );
  return result.data;
}
const admin = (suffix = '', method = 'GET', body) =>
  ok(socket(`/v1/accounts/${account}${suffix}`, method, body), 200).result;
const endpoint = '/v1/spaces/documentation/agents/support';
const expectedBinding = createHash('sha256')
  .update(JSON.stringify(['docs', 'documentation', 'support']))
  .digest('hex');
const stagedFile = 'test-keys/' + expectedBinding + '.key';
const project = (suffix = '', method = 'GET', body) =>
  ok(socket(`${endpoint}${suffix}`, method, body, true), 200, 201, 202);
function writeConfig() {
  const releases = [
    {
      id: 'personal@1',
      contract: 'personal-v1',
      stateSchema: 'personal-v1',
      imageId: ids.personal,
    },
    {
      id: 'personal@2',
      contract: 'personal-v1',
      stateSchema: 'personal-v1',
      imageId: ids.nextPersonal,
    },
    ...['1', '2'].map((version) => ({
      id: `docs-helper@${version}`,
      contract: 'basic-v1',
      stateSchema: 'basic-v1',
      imageId: version === '2' ? ids.nextRuntime : ids.runtime,
      recipe: {
        instructions: `Document helper revision ${version}.`,
        knowledge: [{ title: 'Service guide', text: 'Use published documentation.' }],
        connectors: [
          { id: 'manuals', url: 'https://manuals.example.invalid/mcp', tools: ['search'] },
        ],
      },
    })),
  ];
  const projectConfig = {
    version: 1,
    projects: [
      {
        id: 'docs',
        tokenHash: createHash('sha256').update(projectKey).digest('hex'),
        releases: ['docs-helper@1', 'docs-helper@2'],
        templates: ['docs-helper@1', 'docs-helper@2'],
        maxInstances: 2,
        provider,
        keySource: 'account',
        apiKeyDirectory: `${root}/test-keys`,
      },
    ],
  };
  const seed = `const fs=require('node:fs');const dir=${JSON.stringify(root)};fs.chmodSync(dir,0o700);fs.mkdirSync(dir+'/proxy',{mode:0o700}); fs.mkdirSync(dir+'/test-keys',{mode:0o700}); for(const [name,data] of Object.entries(${JSON.stringify({ 'proxy/initial.Caddyfile': '{\n admin unix//run/personal-agent-host-proxy/admin.sock|0600\n skip_install_trust\n}\n', 'projects.json': JSON.stringify(projectConfig), 'releases.json': JSON.stringify({ version: 1, releases }), [stagedFile]: synthetic })}))fs.writeFileSync(dir+'/'+name,data,{mode:0o600});`;
  docker(
    [
      'run',
      '--rm',
      '-i',
      '--network',
      'none',
      '-v',
      `${state}:${root}`,
      '--entrypoint',
      'node',
      oldHost,
      '-',
    ],
    seed,
  );
}
function startHost(image, modern) {
  const env = {
    BASE_DOMAIN: domain,
    TLS: 'internal',
    UNIT_IMAGE: personal,
    GUARD_IMAGE: guard,
    STATE_DIR: root,
    SUBNET_POOL: subnet,
    DNS_SERVERS: '1.1.1.1',
    PROXY_BIND: '127.0.0.1',
    HTTP_PORT: httpPort,
    HTTPS_PORT: httpsPort,
    PROXY_CONFIG: `${root}/proxy/Caddyfile`,
    PROXY_ADMIN_SOCKET: `${root}/proxy/admin.sock`,
    PROXY_ADMIN_LISTEN: '/run/personal-agent-host-proxy/admin.sock',
    ...(process.env.AGENT_TEST_VM_RUNTIME
      ? { VM_RUNTIME: process.env.AGENT_TEST_VM_RUNTIME }
      : { ALLOW_CONTAINER: 'true' }),
  };
  const flags = Object.entries(env).flatMap(([k, v]) => ['-e', `PERSONAL_AGENT_HOST_${k}=${v}`]);
  if (modern)
    flags.push(
      '-e',
      `ROBOTA_AGENT_PROJECTS_FILE=${root}/projects.json`,
      '-e',
      `ROBOTA_AGENT_RELEASE_CATALOG=${root}/releases.json`,
    );
  docker([
    'run',
    '-d',
    '--name',
    hostName,
    '--init',
    '--network',
    'none',
    '--read-only',
    '--tmpfs',
    '/tmp',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '-v',
    `${state}:${root}`,
    '-v',
    '/var/run/docker.sock:/var/run/docker.sock',
    ...flags,
    image,
    'serve',
  ]);
  if (!resources.containers.includes(hostName)) resources.containers.push(hostName);
}
const unit = (id) => `pah-${resources.installId}-${id}`;
const containerId = (name) =>
  docker(['inspect', '--type', 'container', '--format', '{{.Id}}', name]);
function stateVolume(name, destination) {
  const mount = JSON.parse(docker(['inspect', '--format', '{{json .Mounts}}', name])).find(
    (m) => m.Destination === destination,
  );
  assert.equal(mount?.Type, 'volume');
  const info = JSON.parse(docker(['volume', 'inspect', mount.Name]))[0];
  if (process.env.AGENT_TEST_VM_RUNTIME)
    assert.equal(
      docker(['inspect', '--format', '{{.HostConfig.Runtime}}', name]),
      process.env.AGENT_TEST_VM_RUNTIME,
    );
  return [mount.Name, info.CreatedAt];
}
function installModel(name) {
  // Only the loopback of the synthetic unit listens. No account network or host firewall changes.
  const source = readFileSync(new URL('./fixture-model.mjs', import.meta.url), 'utf8');
  docker([
    'exec',
    '-d',
    '-e',
    `FIXTURE_KEY=${synthetic}`,
    name,
    'node',
    '--input-type=module',
    '-e',
    source,
  ]);
}
function legacyTurn(name, marker) {
  const logs = docker(['logs', name]);
  const match = /HTTP API at (http:\/\/127\.0\.0\.1:[0-9]+) \(bearer printed once\): (\S+)/u.exec(
    logs,
  );
  assert(match, 'synthetic personal agent did not announce its local API');
  return guest(
    name,
    async ({ url, token, marker }) => {
      const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
      const res = await fetch(url + '/submit', {
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: marker }),
      });
      const stream = await res.text();
      const history = await fetch(url + '/messages', { headers }).then((x) => x.text());
      return {
        status: res.status,
        completed: stream.includes('fixture-reply'),
        history: history.includes(marker) && history.includes('fixture-reply'),
      };
    },
    { url: match[1], token: match[2], marker },
  );
}
function historyFiles(name, marker) {
  return guest(
    name,
    async (marker) => {
      const fs = await import('node:fs/promises');
      const path = await import('node:path');
      const dir = '/home/node/.personal/sessions';
      const result = [];
      async function visit(directory) {
        for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
          const p = path.join(directory, entry.name);
          if (entry.isDirectory()) await visit(p);
          else if (entry.isFile()) {
            const text = await fs.readFile(p, 'utf8');
            if (text.includes(marker) && text.includes('fixture-reply'))
              result.push(path.relative(dir, p));
          }
        }
      }
      await visit(dir);
      return result.sort();
    },
    marker,
  );
}
function cleanup() {
  const failures = [];
  const tryRun = (args) => {
    try {
      return docker(args);
    } catch (e) {
      failures.push(e.message);
      return '';
    }
  };
  const erase = (type, filter) => {
    const args = type === 'container' ? ['ps', '-aq'] : [type, 'ls', '-q'];
    for (const id of tryRun([...args, '--filter', filter])
      .split('\n')
      .filter(Boolean))
      tryRun([type, 'rm', ...(type === 'container' ? ['-f'] : []), id]);
  };
  for (const name of resources.containers.reverse()) tryRun(['rm', '-fv', name]);
  const id = resources.installId;
  if (id && /^[a-f0-9]{8}$/u.test(id)) {
    const filter = `label=robota.personal-agent-host.install=${id}`;
    for (const type of ['container', 'network', 'volume']) erase(type, filter);
    tryRun([
      'run',
      '--rm',
      '--network',
      'host',
      '--cap-drop',
      'ALL',
      '--cap-add',
      'NET_ADMIN',
      guard,
      'nft',
      'delete',
      'table',
      'inet',
      `pah_${id}`,
    ]);
    for (const ref of tryRun([
      'image',
      'ls',
      '--format',
      '{{.Repository}}:{{.Tag}}',
      `pah-${id}-images`,
    ])
      .split('\n')
      .filter(Boolean))
      tryRun(['image', 'rm', ref]);
  }
  if (resources.variant) tryRun(['image', 'rm', resources.variant]);
  for (const volume of resources.volumes.reverse()) tryRun(['volume', 'rm', volume]);
  if (failures.length) throw new Error(`Cleanup ${lab} needs attention: ${failures.join(' / ')}`);
}
async function baseline() {
  // Reserve candidates below the normal ephemeral range and check both listeners on the actual
  // engine host. Loopback clients on an active server may occupy a random high port temporarily.
  const checkPorts = `const net=require('node:net'); const {randomInt}=require('node:crypto'); (async()=>{for(let n=0;n<64;n++){const port=randomInt(12000,28000);const listeners=[];try{for(const p of [port,port+1]){const s=net.createServer();await new Promise((ok,no)=>s.once('error',no).listen(p,'127.0.0.1',ok));listeners.push(s)}console.log(port);return}catch{}finally{for(const s of listeners)s.close()}}throw Error('No available test ports')})();`;
  httpsPort = Number(
    docker([
      'run',
      '--rm',
      '--network',
      'host',
      '--cap-drop',
      'ALL',
      '--user',
      'node',
      '--entrypoint',
      'node',
      oldHost,
      '-e',
      checkPorts,
    ]),
  );
  assert(Number.isInteger(httpsPort) && httpsPort >= 12000 && httpsPort < 28000);
  httpPort = httpsPort + 1;
  for (const [key, name] of Object.entries({ personal, nextPersonal, runtime })) {
    ids[key] = docker(['image', 'inspect', '--format', '{{.Id}}', name]);
  }
  // Make a second, intentionally binary-compatible image without building from source. Only its
  // release label changes. The recipes also use different instructions, observed via the model.
  if (nextRuntimeImage) {
    ids.nextRuntime = docker(['image', 'inspect', '--format', '{{.Id}}', nextRuntimeImage]);
  } else {
    const variant = `${lab}:variant`;
    const unopened = docker(['create', '--network', 'none', runtime]);
    try {
      docker(['commit', '--change', `LABEL robota.paas-verification=${lab}`, unopened, variant]);
      resources.variant = variant;
      ids.nextRuntime = docker(['image', 'inspect', '--format', '{{.Id}}', variant]);
    } finally {
      docker(['rm', '-v', unopened]);
    }
  }
  assert.notEqual(ids.runtime, ids.nextRuntime);
  assert.notEqual(ids.personal, ids.nextPersonal, 'The personal upgrade must use another image');
  for (const name of [state, `${lab}-pki`, `${lab}-config`]) {
    docker(['volume', 'create', '--label', `robota.paas-verification=${lab}`, name]);
    resources.volumes.push(name);
  }
  writeConfig();
  docker([
    'run',
    '-d',
    '--name',
    proxyName,
    '--network',
    'host',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--tmpfs',
    '/tmp',
    '--mount',
    `type=volume,source=${state},target=/run/personal-agent-host-proxy,volume-subpath=proxy`,
    '-v',
    `${lab}-pki:/data`,
    '-v',
    `${lab}-config:/config`,
    proxy,
    'caddy',
    'run',
    '--config',
    '/run/personal-agent-host-proxy/initial.Caddyfile',
    '--adapter',
    'caddyfile',
  ]);
  resources.containers.push(proxyName);
  startHost(oldHost, testCreation);
  await until(() => {
    const id = guest(
      hostName,
      async (dir) =>
        JSON.parse(
          await (await import('node:fs/promises')).readFile(dir + '/accounts.json', 'utf8'),
        ).installId,
      root,
    );
    assert.match(id, /^[a-f0-9]{8}$/u);
    resources.installId = id;
  }, 'read test installation ID');
  await until(() => ok(socket('/v1/accounts', 'GET'), 200), 'wait for legacy host');
  const created = admin('', 'PUT', { provider, keySource: 'account', apiKey: synthetic });
  assert.equal(created.imageId, ids.personal);
  const before = {
    volume: stateVolume(unit(account), '/home/node/.personal'),
    container: containerId(unit(account)),
    code: admin('/access-code', 'POST').code,
    created: created.createdAt,
    marker: `test-message-${randomUUID()}`,
  };
  assert(before.code);
  installModel(unit(account));
  const turn = await until(() => {
    const r = legacyTurn(unit(account), before.marker);
    assert.deepEqual(r, { status: 200, completed: true, history: true });
    return r;
  }, 'complete synthetic personal chat');
  assert(turn.history);
  before.histories = await until(() => {
    const files = historyFiles(unit(account), before.marker);
    assert(files.length);
    return files;
  }, 'persist the real legacy conversation');
  console.log(
    'PASS historical host created an isolated personal account and persisted a complete conversation',
  );
  return before;
}
async function run() {
  const before = await baseline();
  if (baselineOnly) return;
  // For migration coverage the previous released host must own both workloads at cutover.
  const verifyExisting = testCreation ? await mixed(before) : undefined;
  const personalBeforeUpgrade = containerId(unit(account));
  docker(['stop', '-t', '20', hostName]);
  docker(['rm', hostName]);
  startHost(host, true);
  await until(() => ok(socket('/v1/accounts', 'GET'), 200), 'wait for new host');
  assert.equal(containerId(unit(account)), personalBeforeUpgrade);
  assert.equal(admin().createdAt, before.created);
  assert.equal(admin('/access-code', 'POST').code, before.code);
  assert.deepEqual(historyFiles(unit(account), before.marker), before.histories);
  console.log(
    'PASS host upgrade preserved the running personal container, identity, code and saved conversation',
  );
  if (verifyExisting) {
    const { verifyCreation } = await import('./verify-creation.mjs');
    await verifyCreation({
      oldHost,
      host,
      hostName,
      state,
      root,
      guest,
      docker,
      until,
      verifyExisting,
      call: (path, method, body, copies) => socket(path, method, body, true, copies),
    });
  } else {
    await mixed(before);
  }
}
async function mixed(before) {
  const probe = `${lab}-client`;
  docker([
    'run',
    '-d',
    '--name',
    probe,
    '--network',
    'host',
    '--user',
    'node',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--entrypoint',
    'sleep',
    oldHost,
    'infinity',
  ]);
  resources.containers.push(probe);
  const ca = docker(['exec', proxyName, 'cat', '/data/caddy/pki/authorities/local/root.crt']);
  const primary = admin('/release', 'PUT', { release: 'personal@1', expectedRevision: null });
  assert.equal(primary.release.id, 'personal@1');
  assert.equal(containerId(unit(account)), before.container);
  const publish = (version) => {
    const input = {
      template: `docs-helper@${version}`,
      recipe: {
        instructions: `Document helper revision ${version}.`,
        knowledge: [{ title: 'Service guide', text: 'Use published documentation.' }],
        connectors: [
          { id: 'manuals', url: 'https://manuals.example.invalid/mcp', tools: ['search'] },
        ],
      },
    };
    const path = `/v1/recipes/search@${version}`;
    const record = ok(socket(path, 'PUT', input, true), 200, 201);
    assert.deepEqual(ok(socket(path, 'PUT', input, true), 200, 201), record);
    assert.equal(ok(socket(path, 'GET', undefined, true), 200).release, record.release);
    return record.release;
  };
  const firstRelease = publish('1');
  const nextRelease = publish('2');
  const base = project('', 'PUT', { release: firstRelease });
  assert.deepEqual(project('', 'PUT', { release: firstRelease }), base);
  const genericAccount = new URL(base.url).hostname.split('.')[0];
  const genericUnit = unit(genericAccount);
  const policyFields = ['releaseId', 'providerType', 'modelId'];
  const matchesPolicy = (observation, approved) =>
    policyFields.every(
      (key) => typeof approved[key] === 'string' && observation[key] === approved[key],
    );
  const approvedPolicy = (releaseId) => ({
    releaseId,
    providerType: provider.type,
    modelId: provider.model,
  });
  function attest(releaseId, releaseRevision, imageId) {
    const response = project('/attestation');
    const serialized = JSON.stringify(response);
    assert(
      ![provider.baseUrl, synthetic, projectKey].some((privateValue) =>
        serialized.includes(privateValue),
      ),
    );
    assert.deepEqual(Object.keys(response).sort(), [
      'createdAt',
      'credentialGeneration',
      'guard',
      'id',
      'imageId',
      'instanceGeneration',
      'modelId',
      'observedAt',
      'projectBinding',
      'projectId',
      'providerRevision',
      'providerType',
      'releaseId',
      'releaseRevision',
      'runtimeGeneration',
      'state',
    ]);
    assert(matchesPolicy(response, approvedPolicy(releaseId)));
    const liveModel = guest(genericUnit, () => ({
      providerType: process.env.ROBOTA_AGENT_PROVIDER,
      modelId: process.env.ROBOTA_AGENT_MODEL,
    }));
    assert.deepEqual(liveModel, { providerType: response.providerType, modelId: response.modelId });
    assert.equal(response.id, genericAccount);
    assert.equal(response.projectId, 'docs');
    assert.equal(response.projectBinding, expectedBinding);
    assert.equal(response.releaseRevision, releaseRevision);
    assert.equal(response.imageId, imageId);
    assert.equal(response.state, 'ready');
    assert.equal(response.guard, 'verified');
    assert(Number.isFinite(Date.parse(response.createdAt)));
    assert(
      Number.isFinite(Date.parse(response.observedAt)) &&
        Date.parse(response.observedAt) >= Date.parse(response.createdAt),
    );
    for (const field of ['instanceGeneration', 'credentialGeneration', 'runtimeGeneration'])
      assert.match(response[field], /^[a-f0-9]{64}$/);
    return response;
  }
  const generations = (value) => [
    value.id,
    value.instanceGeneration,
    value.credentialGeneration,
    value.providerRevision,
    value.createdAt,
  ];
  const firstProof = attest(firstRelease, base.revision, ids.runtime);
  const approved = approvedPolicy(firstRelease);
  // An older host may return a valid generation but omit the public dispatch policy fields.
  const legacy = { ...firstProof };
  for (const key of policyFields) {
    delete legacy[key];
    const incomplete = { ...firstProof };
    delete incomplete[key];
    assert(!matchesPolicy(incomplete, approved));
    assert(!matchesPolicy(firstProof, { ...approved, [key]: 'unapproved' }));
  }
  assert(!matchesPolicy(legacy, approved));
  console.log(
    'PASS synthetic consumer accepted the approved release, provider and model and refused missing fields or a mismatched policy',
  );
  const sameProcess = attest(firstRelease, base.revision, ids.runtime);
  assert.deepEqual(generations(sameProcess), generations(firstProof));
  assert.equal(sameProcess.runtimeGeneration, firstProof.runtimeGeneration);
  function stage(value) {
    guest(
      hostName,
      async ({ file, value }) => {
        const fs = await import('node:fs/promises');
        if (value === null) await fs.unlink(file);
        else await fs.writeFile(file, value, { mode: 0o600 });
      },
      { file: root + '/' + stagedFile, value },
    );
  }
  try {
    const receipt = project('', 'PUT', {
      release: firstRelease,
      requireStagedKey: true,
    }).confirmedCredential;
    assert.deepEqual(receipt, {
      instanceGeneration: firstProof.instanceGeneration,
      credentialGeneration: firstProof.credentialGeneration,
    });
    stage(null);
    assert.deepEqual(project('', 'PUT', { release: firstRelease }), base);
    assert.equal(
      socket(endpoint, 'PUT', { release: firstRelease, requireStagedKey: true }, true).status,
      409,
    );
    stage(randomBytes(32).toString('hex'));
    assert.equal(
      socket(endpoint, 'PUT', { release: firstRelease, requireStagedKey: true }, true).status,
      409,
    );
    assert.equal(socket(endpoint, 'PUT', { release: firstRelease }, true).status, 409);
    assert.equal(project().revision, base.revision);
  } finally {
    stage(synthetic);
  }
  assert.deepEqual(project('', 'PUT', { release: firstRelease }), base);
  const originalUnitId = containerId(genericUnit);
  docker(['restart', genericUnit]);
  const afterRestart = await until(() => {
    const observed = attest(firstRelease, base.revision, ids.runtime);
    assert.notEqual(observed.runtimeGeneration, firstProof.runtimeGeneration);
    return observed;
  }, 'observe the restarted workload generation');
  assert.equal(containerId(genericUnit), originalUnitId);
  assert.deepEqual(generations(afterRestart), generations(firstProof));
  console.log(
    'PASS scoped attestation matched the live binding and release; conflicting staged key was refused and restarting the same container changed only its runtime generation',
  );
  const serviceVolume = stateVolume(genericUnit, '/var/lib/robota-agent');
  installModel(genericUnit);
  function tlsRequest(url, method, token, body, expectedRevision) {
    return guest(
      probe,
      async ({ url, method, token, body, ca, port, expectedRevision }) => {
        const { request } = await import('node:https');
        const target = new URL(url);
        return new Promise((resolve, reject) => {
          const req = request(
            {
              host: '127.0.0.1',
              port,
              servername: target.hostname,
              ca,
              path: target.pathname,
              method,
              headers: {
                host: target.host,
                ...(expectedRevision ? { 'if-match': JSON.stringify(expectedRevision) } : {}),
                ...(token ? { authorization: `Bearer ${token}` } : {}),
                'content-type': 'application/json',
              },
            },
            (res) => {
              let text = '';
              res.on('data', (chunk) => (text += chunk));
              res.on('end', () => {
                let data;
                try {
                  data = JSON.parse(text);
                } catch {
                  data = text;
                }
                resolve({ status: res.statusCode, data });
              });
            },
          );
          req.setTimeout(30000, () => req.destroy(new Error('request timed out')));
          req.on('error', reject);
          req.end(body === undefined ? undefined : JSON.stringify(body));
        });
      },
      { url, method, token, body, ca, port: httpsPort, expectedRevision },
    );
  }
  const session = randomUUID();
  const ticket = () => project(`/sessions/${session}/ticket`, 'POST', {});
  const credential = ticket();
  // The test uses Caddy's private CA and validates the account hostname; no DNS or external provider is used.
  const request = (suffix, method = 'GET', body, auth = credential) =>
    tlsRequest(auth.url + suffix, method, auth.token, body);
  function turn(message, expected, auth = credential) {
    const rid = randomUUID();
    const path = `/runs/${rid}`;
    ok(request(path, 'PUT', { message }, auth), 202);
    const sse = ok(request(`${path}/events`, 'GET', undefined, auth), 200);
    assert.equal(typeof sse, 'string');
    assert(sse.includes(expected), 'stream lacks the recipe-specific answer');
    const result = ok(request(path, 'GET', undefined, auth), 200);
    assert.equal(result.status, 'completed');
    assert.equal(result.response, expected);
    assert.equal(ok(request(path, 'PUT', { message }, auth), 200).id, rid);
    assert.equal(request(path, 'PUT', { message: message + ' changed' }, auth).status, 409);
    return result;
  }
  await until(() => ok(request('', 'PUT', {}), 200, 201), 'create session through trusted HTTPS');
  assert.equal(request('', 'PUT', {}, { ...credential, token: 'invalid' }).status, 403);
  // Run the same copyable client delivered to an external service. This container mounts only
  // its own project credentials and the project socket. It has no engine or host-admin socket.
  await guest(
    hostName,
    async ({ dir, key, ca }) => {
      const fs = await import('node:fs/promises');
      await fs.mkdir(dir, { mode: 0o700 });
      await fs.writeFile(dir + '/token', key, { mode: 0o600 });
      await fs.writeFile(dir + '/ca.crt', ca, { mode: 0o600 });
    },
    { dir: root + '/test-client', key: projectKey, ca },
  );
  const clientReply = docker(
    [
      'run',
      '--rm',
      '-i',
      '--network',
      'host',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--add-host',
      new URL(base.url).hostname + ':127.0.0.1',
      '--mount',
      `type=volume,source=${state},target=/project,volume-subpath=projects,readonly`,
      '--mount',
      `type=volume,source=${state},target=/client,volume-subpath=test-client,readonly`,
      '-e',
      'ROBOTA_PROJECT_SOCKET=/project/projects.sock',
      '-e',
      'ROBOTA_PROJECT_TOKEN_FILE=/client/token',
      '-e',
      'NODE_EXTRA_CA_CERTS=/client/ca.crt',
      '--entrypoint',
      'node',
      oldHost,
      '--input-type=module',
      '-',
      'documentation',
      'support',
      firstRelease,
      'client example',
    ],
    readFileSync(new URL('./chat.mjs', import.meta.url)),
  );
  assert(clientReply.includes('fixture-reply-v1'), 'build-free service client reply');
  const otherSession = credential.url.replace(session, randomUUID());
  assert.equal(tlsRequest(otherSession, 'PUT', credential.token, {}).status, 403);
  const initial = turn('first document question', 'fixture-reply-v1');
  assert.equal(containerId(unit(account)), before.container);
  const previousBasic = containerId(genericUnit);
  const slowPath = '/runs/' + randomUUID();
  ok(request(slowPath, 'PUT', { message: 'hold-until-release-check' }), 202);
  assert.equal(ok(request(slowPath), 200).status, 'running');
  assert.equal(
    socket(
      endpoint + '/release',
      'PUT',
      { release: nextRelease, expectedRevision: base.revision },
      true,
    ).status,
    409,
  );
  assert.equal(containerId(genericUnit), previousBasic);
  assert(ok(request(slowPath + '/events'), 200).includes('fixture-reply-v1'));
  assert.equal(ok(request(slowPath), 200).status, 'completed');
  const second = project('/release', 'PUT', {
    release: nextRelease,
    expectedRevision: base.revision,
  });
  assert.equal(second.release, nextRelease);
  assert.equal(docker(['inspect', '--format', '{{.Image}}', genericUnit]), ids.nextRuntime);
  assert.notEqual(second.revision, base.revision);
  const upgradedProof = attest(nextRelease, second.revision, ids.nextRuntime);
  assert.deepEqual(generations(upgradedProof), generations(firstProof));
  assert.notEqual(upgradedProof.runtimeGeneration, afterRestart.runtimeGeneration);
  assert.notEqual(containerId(genericUnit), previousBasic);
  assert.equal(containerId(unit(account)), before.container);
  installModel(genericUnit);
  const atSecond = ticket();
  assert.deepEqual(ok(request(`/runs/${initial.id}`, 'GET', undefined, atSecond), 200), initial);
  const later = turn('second document question', 'fixture-reply-v2', atSecond);
  function grant(method, revision, body) {
    const ticketBody = {
      method,
      ...(revision ? { expectedRevision: revision } : {}),
      ...(body
        ? { bodySha256: createHash('sha256').update(JSON.stringify(body)).digest('hex') }
        : {}),
    };
    const authorization = project('/connectors/manuals/ticket', 'POST', ticketBody);
    return tlsRequest(authorization.url, method, authorization.token, body, revision);
  }
  const initialGrant = ok(grant('GET'), 200);
  assert.equal(initialGrant.revision, 'initial');
  const approval = ok(
    grant('PUT', initialGrant.revision, {
      tools: ['search'],
      endpoint: 'https://manuals.example.invalid/mcp',
      bearerToken: randomBytes(32).toString('hex'),
    }),
    200,
  );
  assert.notEqual(approval.revision, initialGrant.revision);
  const reverted = project('/rollback', 'POST', { expectedRevision: second.revision });
  assert.equal(reverted.release, base.release);
  const rollbackProof = attest(firstRelease, reverted.revision, ids.runtime);
  assert.deepEqual(generations(rollbackProof), generations(firstProof));
  assert.notEqual(rollbackProof.runtimeGeneration, upgradedProof.runtimeGeneration);
  console.log(
    'PASS upgrade and rollback reported the observed image and new runtime generation, preserved account and provider credential identity, and retained working original provider authorization',
  );
  let currentBasic = containerId(genericUnit);
  assert.equal(docker(['inspect', '--format', '{{.Image}}', genericUnit]), ids.runtime);
  const afterRollback = ticket();
  const heldGrant = ok(grant('GET'), 200);
  assert.equal(heldGrant.revision, approval.revision);
  assert.deepEqual(heldGrant.tools, ['search']);
  assert.equal(grant('DELETE', 'initial').status, 412);
  assert.deepEqual(ok(grant('GET'), 200), heldGrant);
  ok(grant('DELETE', heldGrant.revision), 200);
  assert.deepEqual(ok(grant('GET'), 200).tools, []);
  console.log(
    'PASS scoped connector approval survived release rollback, stale revocation was refused and the current owner revision revoked the grant',
  );
  for (const completed of [initial, later])
    assert.deepEqual(
      ok(request(`/runs/${completed.id}`, 'GET', undefined, afterRollback), 200),
      completed,
    );
  assert.equal(containerId(unit(account)), before.container);
  assert.deepEqual(historyFiles(unit(account), before.marker), before.histories);
  console.log(
    'PASS service API, scoped HTTPS ticket, streaming, duplicate run handling, busy release refusal, changed recipe behavior and rollback retained both runs without restarting Personal',
  );
  admin('/suspend', 'POST', {});
  const next = admin('/release', 'PUT', {
    release: 'personal@2',
    expectedRevision: primary.release.revision,
  });
  assert.equal(next.imageId, ids.nextPersonal);
  admin('/resume', 'POST', {});
  assert.deepEqual(historyFiles(unit(account), before.marker), before.histories);
  assert.equal(admin('/access-code', 'POST').code, before.code);
  assert.equal(containerId(genericUnit), currentBasic);
  admin('/suspend', 'POST', {});
  const revertedPersonal = admin('/rollback-release', 'POST', {
    expectedRevision: next.release.revision,
  });
  assert.equal(revertedPersonal.imageId, ids.personal);
  admin('/resume', 'POST', {});
  assert.equal(admin('/access-code', 'POST').code, before.code);
  assert.deepEqual(historyFiles(unit(account), before.marker), before.histories);
  assert.equal(containerId(genericUnit), currentBasic);
  assert.equal(project().release, firstRelease);
  await guest(
    hostName,
    async ({ file, body }) => {
      const fs = await import('node:fs/promises');
      await fs.writeFile(file, JSON.stringify(body), { mode: 0o600 });
    },
    {
      file: root + '/test-client/reopen.json',
      body: {
        url: admin().url,
        code: before.code,
        session: before.histories[0]
          .split('/')
          .at(-1)
          .replace(/\.json$/u, ''),
        marker: before.marker,
      },
    },
  );
  const reopened = docker(
    [
      'run',
      '--rm',
      '-i',
      '--network',
      'host',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--add-host',
      new URL(admin().url).hostname + ':127.0.0.1',
      '--mount',
      `type=volume,source=${state},target=/client,volume-subpath=test-client,readonly`,
      '-e',
      'NODE_EXTRA_CA_CERTS=/client/ca.crt',
      '--entrypoint',
      'node',
      oldHost,
      '--input-type=module',
      '-',
    ],
    readFileSync(new URL('./verify-personal-history.mjs', import.meta.url)),
  );
  assert.equal(reopened, 'verified personal transcript');
  assert.deepEqual(stateVolume(unit(account), '/home/node/.personal'), before.volume);
  assert.deepEqual(stateVolume(genericUnit, '/var/lib/robota-agent'), serviceVolume);
  assert.deepEqual(ok(request(`/runs/${later.id}`, 'GET', undefined, ticket()), 200), later);
  console.log(
    'PASS personal image upgrade and rollback retained its conversation and code; the service unit ID and its saved run remained unchanged',
  );
  if (nextRuntimeImage) {
    const personalId = containerId(unit(account));
    const selected = project('/release', 'PUT', {
      release: nextRelease,
      expectedRevision: reverted.revision,
    });
    assert.equal(containerId(unit(account)), personalId);
    installModel(genericUnit);
    const selectedBasic = containerId(genericUnit);
    admin('/suspend', 'POST', {});
    const selectedPersonal = admin('/release', 'PUT', {
      release: 'personal@2',
      expectedRevision: revertedPersonal.release.revision,
    });
    admin('/resume', 'POST', {});
    installModel(unit(account));
    assert.equal(containerId(genericUnit), selectedBasic);
    assert.equal(docker(['inspect', '--format', '{{.Image}}', genericUnit]), ids.nextRuntime);
    assert.equal(docker(['inspect', '--format', '{{.Image}}', unit(account)]), ids.nextPersonal);
    const bothBasic = turn(
      'Use the simultaneously updated service agent',
      'fixture-reply-v2',
      ticket(),
    );
    const bothMarker = 'Simultaneously updated Personal agent ' + randomUUID();
    assert.deepEqual(legacyTurn(unit(account), bothMarker), {
      status: 200,
      completed: true,
      history: true,
    });
    const livePersonal = containerId(unit(account));
    project('/rollback', 'POST', { expectedRevision: selected.revision });
    assert.equal(containerId(unit(account)), livePersonal);
    currentBasic = containerId(genericUnit);
    assert.equal(docker(['inspect', '--format', '{{.Image}}', genericUnit]), ids.runtime);
    assert.deepEqual(
      ok(request(`/runs/${bothBasic.id}`, 'GET', undefined, ticket()), 200),
      bothBasic,
    );
    admin('/suspend', 'POST', {});
    admin('/rollback-release', 'POST', { expectedRevision: selectedPersonal.release.revision });
    admin('/resume', 'POST', {});
    assert.equal(containerId(genericUnit), currentBasic);
    assert.equal(docker(['inspect', '--format', '{{.Image}}', unit(account)]), ids.personal);
    assert.equal(admin('/access-code', 'POST').code, before.code);
    assert.deepEqual(historyFiles(unit(account), before.marker), before.histories);
    assert(historyFiles(unit(account), bothMarker).length > 0);
    console.log(
      'PASS exact old/new binaries for both workloads ran and answered together on one host; independent round-trip upgrades retained the sibling container, provider, access code and both generations of transcripts.',
    );
  }
  const currentPersonal = containerId(unit(account));
  return () => {
    assert.equal(containerId(unit(account)), currentPersonal);
    assert.equal(containerId(genericUnit), currentBasic);
    assert.equal(admin('/access-code', 'POST').code, before.code);
    assert.deepEqual(historyFiles(unit(account), before.marker), before.histories);
    assert.deepEqual(stateVolume(unit(account), '/home/node/.personal'), before.volume);
    assert.deepEqual(stateVolume(genericUnit, '/var/lib/robota-agent'), serviceVolume);
    assert.deepEqual(ok(request(`/runs/${later.id}`, 'GET', undefined, ticket()), 200), later);
  };
}
for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
]) {
  process.once(signal, () => {
    try {
      cleanup();
    } finally {
      process.exit(code);
    }
  });
}
try {
  await run();
} catch (error) {
  // Only this script's new, synthetic installation is eligible for diagnostics.
  if (resources.installId) {
    try {
      const reasons = guest(
        hostName,
        async (dir) =>
          (await (await import('node:fs/promises')).readFile(dir + '/audit.log', 'utf8'))
            .trim()
            .split('\n')
            .map((s) => JSON.parse(s))
            .filter((e) => e.result === 'failed')
            .slice(-3)
            .map((e) => [e.command, e.reason]),
        root,
      );
      if (reasons.length)
        process.stderr.write(
          'Fixture host errors ' +
            JSON.stringify(reasons)
              .replaceAll(projectKey, '[redacted]')
              .replaceAll(synthetic, '[redacted]') +
            '\n',
        );
    } catch {
      /* The test also exercises host restarts. */
    }
  }
  throw error;
} finally {
  cleanup();
}
