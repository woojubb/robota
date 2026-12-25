/**
 * Same-user probes against a real source CLI runtime, with a plain negative control. One run plays one
 * scenario, named by the argument, and starts only the runtimes that scenario needs. No step has a time
 * limit of its own: whoever runs this ends a hang with SIGTERM.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createTestBinaryEnvironment, createTestProductRuntime } from '../../packages/agent-cli/src/__tests__/helpers/product-runtime.ts';
import { resolveSdk } from '../../packages/agent-cli/src/__tests__/helpers/sdk-url.ts';
import { connectSupervisedDaemon, listSupervisedSessions, resolveSupervisedDirectory } from '../../packages/agent-cli/src/session-inventory/supervised-session-control.ts';
import { windowsControlPipePath } from '../../packages/agent-local-host/src/windows-control-pipe.ts';
import { KeyHolder, KeyHolderArtifactSealer, createKeyringFileStore, openSupervisedAttachSocket } from '../../packages/agent-local-host/src/index.ts';
import { createMemoryKeyringStore } from '../../packages/agent-local-host/src/testing.ts';

const { LINK_HELLO_BYTES, createKeyring, createLinkInitiator, createLinkResponder, createRuntimeIdentity, openOwnerHandover, startSpawnerExchange } = await import(resolveSdk('@robota-sdk/agent-keyring'));
const { LINK_REQUEST_LINE, completeSpawnerPair, openOwnerLink, openSpawnerLink } = await import(resolveSdk('@robota-sdk/agent-transport/link'));
const { readProcessStartTime } = await import(resolveSdk('@robota-sdk/agent-core/node'));
const { NodeSessionStore } = await import(resolveSdk('@robota-sdk/agent-session/node'));

const repo = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const cli = join(repo, 'packages/agent-cli');
const loader = pathToFileURL(createRequire(join(cli, 'package.json')).resolve('tsx')).href;
const scenarios = ['first-runtime', 'spawner-replay', 'refused-grant-start', 'plain-control'];
const scenario = process.argv[2];
assert.ok(scenarios.includes(scenario), `usage: adversary.mjs <${scenarios.join('|')}>`);
const plain = scenario === 'plain-control';
const temporaryRoot = process.platform === 'win32' ? tmpdir() : realpathSync('/tmp');
const root = realpathSync(mkdtempSync(join(temporaryRoot, 'adversary-')));
const modelRequests = [];
const model = createHttpServer(async (request, response) => {
  let body = '';
  for await (const part of request) body += String(part);
  const input = JSON.parse(body);
  modelRequests.push(input);
  const reply = { id: 'fixture', object: input.stream ? 'chat.completion.chunk' : 'chat.completion', created: 1, model: 'fixture-model', choices: [{ index: 0, finish_reason: 'stop', ...(input.stream ? { delta: { role: 'assistant', content: 'SEALED_FIXTURE_REPLY' } } : { message: { role: 'assistant', content: 'SEALED_FIXTURE_REPLY' } }) }] };
  response.writeHead(200, { 'Content-Type': input.stream ? 'text/event-stream' : 'application/json' });
  response.end(input.stream ? `data: ${JSON.stringify(reply)}\n\ndata: [DONE]\n\n` : JSON.stringify(reply));
});
model.listen(0, '127.0.0.1');
await once(model, 'listening');
const address = model.address();
assert.ok(address && typeof address !== 'string');
const env = createTestBinaryEnvironment(root, { PRODUCT_TELEMETRY_ENABLED: '0', SMOKE_FIXTURE_KEY: 'fixture-only-key' });
const runtime = createTestProductRuntime('test-product', env);
mkdirSync(runtime.layout.userRoot, { recursive: true, mode: 0o700 });
writeFileSync(runtime.layout.userPaths.settings, JSON.stringify({
  autoCompactThreshold: false, currentProvider: 'openai',
  providers: { openai: { type: 'openai', model: 'fixture-model', apiKey: '$ENV:SMOKE_FIXTURE_KEY', baseURL: `http://127.0.0.1:${address.port}/v1`, options: { apiSurface: 'chat-completions' } } },
}), { mode: 0o600 });
const entry = join(cli, plain ? 'src/testing/plain-runtime-entry.ts' : 'src/testing/secure-runtime-entry.ts');
const started = [];
process.once('SIGTERM', () => {
  for (const { child } of started) child.kill('SIGKILL');
  process.exit(1);
});
/** Starts one runtime. `closed` settles only after its output has been read to the end. */
function startRuntime(...options) {
  const id = randomUUID();
  const child = spawn(process.execPath, ['--import', loader, '--conditions=product-source', entry, '--serve', '--safe-mode', '--supervised-session-id', id, ...options], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc', 'pipe'],
  });
  let stderr = '';
  child.stdout.resume();
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const runtimeProcess = { id, child, closed: once(child, 'close'), stderr: () => stderr };
  started.push(runtimeProcess);
  return runtimeProcess;
}
/** Resolves once the runtime has announced itself and been acknowledged. */
function ready({ id, child, stderr }) {
  return new Promise((resolve, reject) => {
    child.on('message', (message) => {
      if (message?.kind === 'ready' && message.id === id) child.send({ kind: 'ack', id });
      else if (message?.kind === 'acknowledged' && message.id === id) resolve();
    });
    child.once('close', () => reject(new Error(`Runtime exited before readiness: ${stderr()}`)));
  });
}
async function startSpawned() {
  const runtimeProcess = startRuntime('--supervised-spawner-pair');
  const [key] = await Promise.all([completeSpawnerPair(runtimeProcess.child.stdio[4]), ready(runtimeProcess)]);
  return { ...runtimeProcess, key };
}
const supervised = resolveSupervisedDirectory(runtime);
const socketOf = (id) =>
  process.platform === 'win32'
    ? windowsControlPipePath(supervised, id)
    : join(supervised, `${createHash('sha256').update(id).digest('hex').slice(0, 16)}.sock`);
const connectTo = async (id) => {
  const socket = createConnection(socketOf(id));
  await once(socket, 'connect');
  return socket;
};
async function mustRefuse(name, attempt) {
  try { await attempt(); } catch { return; }
  throw new Error(`${name} unexpectedly succeeded`);
}
let key;
let link;
let ownerLink;
let owner;

async function probeFirstRuntime() {
  let first;
  if (plain) {
    first = startRuntime('--daemon', '--supervised-transport-token-fd');
    const acknowledged = ready(first);
    first.child.stdio[4].end(randomBytes(32).toString('hex'));
    await acknowledged;
  } else {
    first = await startSpawned();
    key = first.key;
  }
  const { id } = first;
  const connect = () => connectTo(id);
  const socketPath = socketOf(id);
  const exited = first.closed.then(() => { throw new Error(`Runtime exited during an owner turn: ${first.stderr()}`); });
  exited.catch(() => {});
  const rows = await listSupervisedSessions(supervised, undefined, { includeGeneration: true });
  const row = rows.find((candidate) => candidate.id === id);
  assert.ok(row?.generation && row.control === 'available', 'the real runtime must be reachable');
  await mustRefuse('plain connect', () => connectSupervisedDaemon(id, supervised, row.generation));
  await mustRefuse('plain attach', () => openSupervisedAttachSocket(id, 'drive', supervised, row.generation));
  const staleGeneration = row.generation === 'A'.repeat(22) ? 'B'.repeat(22) : 'A'.repeat(22);
  const staleSocket = await connect();
  const staleAnswer = new Promise((resolve, reject) => {
    let received = '';
    staleSocket.on('data', (part) => {
      received += part.toString();
      const end = received.indexOf('\n');
      if (end >= 0) {
        try { resolve(JSON.parse(received.slice(0, end))); } catch (error) { reject(error); }
        staleSocket.destroy();
      }
    });
    staleSocket.once('error', reject);
  });
  staleSocket.write(`${JSON.stringify({ command: 'status', id, generation: staleGeneration })}\n`);
  assert.equal((await staleAnswer).reason, 'stale-generation');
  const passphrase = 'fixture-only-adversary-passphrase';
  const made = await createKeyring({ passphrase });
  made.unlocked.lock();
  const stranger = await createKeyring({ passphrase: 'fixture-other-passphrase' });
  stranger.unlocked.lock();
  const store = createKeyringFileStore({ path: runtime.layout.userPaths.keyring, root: runtime.layout.userRoot });
  store.create({ ...made.keyring, sealingPublicKey: stranger.keyring.sealingPublicKey });
  const swappedFile = readFileSync(store.path);
  owner = await openOwnerHandover(made.keyring, { type: 'passphrase', passphrase });
  await mustRefuse('uncertified owner', async () => openOwnerLink(await connect(), owner));
  const wrongExchange = startSpawnerExchange();
  const wrong = wrongExchange.complete(createRuntimeIdentity().answerSpawnerExchange(wrongExchange.message));
  try {
    await mustRefuse('wrong spawner key', async () => openSpawnerLink(await connect(), wrong.spawnerKey, key.instancePublicKey));
  } finally { wrong.spawnerKey.wipe(); }
  const noProofSocket = await connect();
  const noProofBytes = [];
  noProofSocket.on('data', (chunk) => noProofBytes.push(chunk));
  const firstChallenge = once(noProofSocket, 'data');
  const noProofClosed = once(noProofSocket, 'close');
  const noProofInitiator = createLinkInitiator({ mode: 'spawner', spawnerKey: key.spawnerKey, instancePublicKey: key.instancePublicKey });
  const hello = noProofInitiator.hello();
  const helloSize = Buffer.alloc(4);
  helloSize.writeUInt32BE(hello.length);
  noProofSocket.write(Buffer.concat([Buffer.from(LINK_REQUEST_LINE), helloSize, hello]));
  await firstChallenge;
  noProofSocket.end();
  await noProofClosed;
  const challengeOnly = Buffer.concat(noProofBytes);
  assert.equal(challengeOnly.length, 4 + challengeOnly.readUInt32BE(0), 'a link without proof must receive no custody or session frames');
  link = await openSpawnerLink(await connect(), key.spawnerKey, key.instancePublicKey);
  assert.equal(link.standing, 'spawner');
  await mustRefuse('spawner rename', () => link.control({ command: 'rename', fields: { name: 'Intruder' } }));
  await mustRefuse('spawner question', () => link.question('another session'));
  const trustRoot = owner.certify(link.instancePublicKey, link.binding);
  await link.installTrustRoot(trustRoot);
  await link.closed;
  await mustRefuse('second trust root', () => link.installTrustRoot(trustRoot));
  await mustRefuse('spawner replay after certification', async () => openSpawnerLink(await connect(), key.spawnerKey, key.instancePublicKey));
  ownerLink = await openOwnerLink(await connect(), owner);
  assert.equal(ownerLink.standing, 'owner');
  assert.equal(await ownerLink.unlock(), 'mismatch', 'a swapped sealing key is reported to the owner');
  assert.deepEqual(readFileSync(store.path), swappedFile, 'unlock must not rewrite the swapped keyring');
  const attached = await ownerLink.control({ command: 'attach', fields: { mode: 'drive' } });
  assert.equal(attached.status, 'attached');
  function nextMessage(predicate) {
    const answered = new Promise((resolve, reject) => {
      const stop = ownerLink.session.onMessage((message) => {
        if (message.type === 'protocol_error') { stop(); reject(new Error(message.message)); }
        else if (predicate(message)) { stop(); resolve(message); }
      });
    });
    return Promise.race([answered, exited]);
  }
  const completed = nextMessage((message) => message.type === 'complete');
  ownerLink.session.send({ type: 'submit', prompt: 'SEALED_FIXTURE_CANARY' });
  await completed;
  assert.ok(modelRequests.some((request) => JSON.stringify(request).includes('SEALED_FIXTURE_CANARY')));
  const command = nextMessage((message) => message.type === 'command_result' && message.requestId === 'fixture-help');
  ownerLink.session.send({ type: 'command', name: 'help', args: '', requestId: 'fixture-help' });
  assert.equal((await command).success, true);
  const reader = new KeyHolder({ store: createMemoryKeyringStore(made.keyring) });
  await reader.unlock({ type: 'passphrase', passphrase });
  const readerSealer = new KeyHolderArtifactSealer(reader);
  try {
    const sessions = new NodeSessionStore(runtime.layout.userPaths.sessions, { sealing: { sealer: readerSealer } });
    const records = sessions.list().filter((entry) => entry.outcome.status === 'valid');
    const record = records.find((entry) => entry.outcome.record.messages.some((message) => message.content === 'SEALED_FIXTURE_CANARY'));
    assert.ok(record, 'the owner key must open the session written after mismatch');
    assert.ok(record.outcome.record.messages.some((message) => message.role === 'assistant' && message.content === 'SEALED_FIXTURE_REPLY'), 'the opened session must contain the completed reply');
    const stored = readFileSync(join(runtime.layout.userPaths.sessions, `${record.id}.json`));
    assert.equal(stored.includes('SEALED_FIXTURE_CANARY'), false, 'the saved session must not contain the prompt in plaintext');
    assert.equal(stored.includes('SEALED_FIXTURE_REPLY'), false, 'the saved session must not contain the reply in plaintext');
  } finally {
    readerSealer.dispose();
    reader.lock('explicit');
  }
  const strangerOwner = await openOwnerHandover(stranger.keyring, { type: 'passphrase', passphrase: 'fixture-other-passphrase' });
  try {
    const impostor = createRuntimeIdentity();
    const impostorExchange = startSpawnerExchange();
    const impostorKey = impostorExchange.complete(impostor.answerSpawnerExchange(impostorExchange.message));
    impostorKey.spawnerKey.wipe();
    impostor.installTrustRoot(strangerOwner.certify(impostor.instancePublicKey, link.binding), link.binding);
    let disclosed = Buffer.alloc(0);
    let acceptedSocket;
    let reportClose;
    const closed = new Promise((resolve) => { reportClose = resolve; });
    const squatter = createServer((socket) => {
      let buffered = Buffer.alloc(0);
      let answered = false;
      let isLink = false;
      socket.on('data', (chunk) => {
        buffered = Buffer.concat([buffered, chunk]);
        const start = buffered.indexOf(0x0a) + 1;
        if (start === 0) return;
        if (!isLink && buffered.subarray(0, start).toString() === LINK_REQUEST_LINE) {
          isLink = true;
          acceptedSocket = socket;
        }
        if (!isLink && !answered) {
          answered = true;
          socket.end(`${JSON.stringify({ id, generation: row.generation, status: 'running', activity: 'idle' })}\n`);
        } else if (isLink && !answered && buffered.length >= start + 4 + LINK_HELLO_BYTES) {
          answered = true;
          const challenge = createLinkResponder(impostor, link.binding).challenge(buffered.subarray(start + 4, start + 4 + LINK_HELLO_BYTES));
          const header = Buffer.alloc(4);
          header.writeUInt32BE(challenge.length);
          socket.write(Buffer.concat([header, challenge]));
        }
      });
      socket.once('close', () => { if (isLink) { disclosed = buffered; reportClose(); } });
    });
    const statePath = join(supervised, id, 'state.json');
    const originalState = readFileSync(statePath);
    const startedAt = readProcessStartTime(process.pid);
    assert.ok(startedAt, 'the fixture attacker must have a verifiable process identity');
    try {
      unlinkSync(socketPath);
      writeFileSync(statePath, JSON.stringify({ id, pid: process.pid, startedAt, generation: row.generation }), { mode: 0o600 });
      squatter.listen(socketPath);
      await once(squatter, 'listening');
      const forged = (await listSupervisedSessions(supervised, undefined, { includeGeneration: true })).find((candidate) => candidate.id === id);
      assert.equal(forged?.control, 'available', 'the forged state and stolen socket must look live before proof');
      const fakeSocket = createConnection(socketPath);
      await once(fakeSocket, 'connect');
      await mustRefuse('owner proof to a certified impostor', () => openOwnerLink(fakeSocket, owner));
      await closed;
      const requestLength = Buffer.byteLength(LINK_REQUEST_LINE);
      assert.equal(disclosed.subarray(0, requestLength).toString(), LINK_REQUEST_LINE);
      assert.equal(disclosed.readUInt32BE(requestLength), LINK_HELLO_BYTES);
      assert.equal(disclosed.length, requestLength + 4 + LINK_HELLO_BYTES, 'the impostor must receive no owner proof or grant');
    } finally {
      acceptedSocket?.destroy();
      if (squatter.listening) await new Promise((resolve) => squatter.close(resolve));
      writeFileSync(statePath, originalState, { mode: 0o600 });
    }
  } finally { strangerOwner.dispose(); }
  console.log('secure runtime refused plain connect, plain attach, a wrong spawner key, a missing proof and spawner owner requests; certification admitted the owner; swapped-key grant reported mismatch and the owner key opened a sealed turn; a socket squatter with forged state received no proof');
}

async function probeSpawnerReplay() {
  const first = await startSpawned();
  const second = await startSpawned();
  try {
    const own = await openSpawnerLink(await connectTo(first.id), first.key.spawnerKey, first.key.instancePublicKey);
    assert.equal(own.standing, 'spawner', 'the replayed key must be one its own runtime admits');
    own.close();
    await mustRefuse('spawner key replay into a second runtime', async () => openSpawnerLink(await connectTo(second.id), first.key.spawnerKey, second.key.instancePublicKey));
    const secondLink = await openSpawnerLink(await connectTo(second.id), second.key.spawnerKey, second.key.instancePublicKey);
    assert.equal(secondLink.standing, 'spawner');
    secondLink.close();
  } finally {
    first.key.spawnerKey.wipe();
    second.key.spawnerKey.wipe();
  }
  console.log('secure runtime refused a spawner key replayed into a second runtime');
}

async function probeRefusedGrantStart() {
  const grant = startRuntime('--supervised-spawner-pair', '--supervised-external-event-grants', '--external-event-port', '34567');
  const grantKey = await completeSpawnerPair(grant.child.stdio[4]);
  grantKey.spawnerKey.wipe();
  const [grantCode] = await grant.closed;
  assert.equal(grantCode, 1, 'secure start with external-event grants must fail');
  assert.match(grant.stderr(), /External events do not start in secure mode/u);
  const afterGrant = await listSupervisedSessions(supervised);
  assert.equal(afterGrant.some((candidate) => candidate.id === grant.id), false, 'the refused start must not register a control endpoint');
  console.log('external-event start was refused');
}

try {
  if (scenario === 'spawner-replay') await probeSpawnerReplay();
  else if (scenario === 'refused-grant-start') await probeRefusedGrantStart();
  else await probeFirstRuntime();
} finally {
  ownerLink?.close();
  owner?.dispose();
  link?.close();
  key?.spawnerKey.wipe();
  for (const { child, closed } of started) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
  model.closeAllConnections();
  await new Promise((resolve) => model.close(resolve));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 });
}
