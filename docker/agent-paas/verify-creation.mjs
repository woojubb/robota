// Invoked by verify-releases.mjs with AGENT_TEST_CREATION=1 on an isolated development engine.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = 'docs';
const space = 'documentation';
const slot = 'receipts';
const release = 'docs-helper@1';
const path = `/v1/spaces/${space}/agents/${slot}`;
const binding = createHash('sha256')
  .update(JSON.stringify([project, space, slot]))
  .digest('hex');

function intent(slotGeneration) {
  const id = randomUUID();
  const key = randomBytes(32).toString('base64url');
  const ownerGeneration = randomUUID();
  const credentialVersion = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'robota-receipt-'));
  try {
    const file = join(dir, 'intent.json');
    const input = {
      projectId: project,
      space,
      slot,
      operationId: id,
      slotGeneration,
      ownerGeneration,
      credentialVersion,
      release,
    };
    writeFileSync(file, JSON.stringify(input), { mode: 0o600 });
    const client = fileURLToPath(new URL('./creation-intent.mjs', import.meta.url));
    const result = JSON.parse(
      execFileSync(process.execPath, [client, file], { input: key, encoding: 'utf8' }),
    );
    assert.equal(result.operationPath, path + '/creation-operations/' + id);
    assert.equal(result.stagedFilename, binding + '.' + id + '.' + credentialVersion + '.key');
    return {
      key,
      path: result.operationPath,
      file: result.stagedFilename,
      digest: result.intentDigest,
      body: result.body,
    };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const ok = ({ status, data }) => {
  assert.equal(status, 200);
  return data;
};

export async function verifyCreation({
  oldHost,
  hostName,
  state,
  root,
  guest,
  docker,
  until,
  verifyExisting,
  call,
}) {
  verifyExisting();
  guest(
    hostName,
    async (dir) => {
      const fs = await import('node:fs/promises');
      const file = dir + '/projects.json';
      const p = JSON.parse(await fs.readFile(file, 'utf8'));
      if (p.version !== 1 || p.projects.length !== 1 || p.projects[0].id !== 'docs') {
        throw Error('Unrecognized synthetic project');
      }
      p.version = 2;
      p.projects[0].creationMode = 'operations';
      await fs.writeFile(file + '.next', JSON.stringify(p), { mode: 0o600 });
      await fs.rename(file + '.next', file);
    },
    root,
  );
  const read = (p) => ok(call(p, 'GET'));
  const request = (op, method, suffix = '') => ok(call(op.path + suffix, method, op.body));
  const stage = (op, value) =>
    guest(
      hostName,
      async ({ file, value }) => {
        const fs = await import('node:fs/promises');
        if (value === null) await fs.unlink(file);
        else await fs.writeFile(file, value, { mode: 0o600 });
      },
      { file: root + '/test-keys/' + op.file, value },
    );
  async function restart() {
    docker(['kill', hostName]);
    docker(['start', hostName]);
    await until(() => read(path + '/creation-slot'), 'restore the project socket');
  }
  assert.equal(read(path + '/creation-slot').slotGeneration, 1);
  const cancelled = intent(1);
  assert.equal(call(cancelled.path, 'GET').status, 404);
  const tombstone = request(cancelled, 'PUT', '/cancellation');
  assert.equal(tombstone.status, 'cancelled');
  assert.equal(tombstone.projectBinding, binding);
  assert.equal(tombstone.intentDigest, cancelled.digest);
  assert.deepEqual(request(cancelled, 'PUT'), tombstone);
  assert.deepEqual(request(cancelled, 'POST', '/execute'), tombstone);
  assert.equal(call(path, 'PUT', { release }).status, 409);
  assert.equal(call(path, 'GET').status, 404);
  await restart();
  assert.deepEqual(read(cancelled.path), tombstone);
  assert.deepEqual(request(cancelled, 'PUT', '/cancellation'), tombstone);
  const changed = { ...cancelled.body, ownerGeneration: randomUUID() };
  assert.equal(call(cancelled.path, 'PUT', changed).status, 409);
  console.log(
    'PASS cancellation before staging survived a host kill; late prepare, execute and cancellation returned the original receipt without creating a guest',
  );

  const next = ok(call(path + '/creation-slot/advance', 'POST', { expectedGeneration: 1 }));
  assert.equal(next.slotGeneration, 2);
  assert.equal(
    call(path + '/creation-slot/advance', 'POST', { expectedGeneration: 1 }).status,
    409,
  );
  const stale = intent(1);
  assert.equal(call(stale.path, 'PUT', stale.body).status, 409);
  const active = intent(2);
  const prepared = request(active, 'PUT');
  assert.equal(prepared.status, 'prepared');
  await restart();
  assert.deepEqual(read(active.path), prepared);
  stage(active, randomBytes(32).toString('base64url'));
  assert.equal(call(active.path + '/execute', 'POST', active.body).status, 409);
  assert.deepEqual(read(active.path), prepared);
  assert.equal(call(path, 'GET').status, 404);
  stage(active, active.key);
  const [first, duplicate] = call(active.path + '/execute', 'POST', active.body, 2).map(ok);
  assert.equal(first.status, 'committed');
  assert.equal(first.intentDigest, active.digest);
  assert.deepEqual(duplicate, first);
  stage(active, null);
  await restart();
  assert.deepEqual(request(active, 'POST', '/execute'), first);
  assert.deepEqual(request(active, 'PUT', '/cancellation'), first);
  const current = read(path + '/attestation');
  assert.equal(current.releaseId, release);
  assert.equal(current.projectBinding, binding);
  assert.equal(current.instanceGeneration, first.instanceGeneration);
  assert.equal(current.credentialGeneration, first.credentialGeneration);
  assert.equal(current.releaseRevision, first.releaseRevision);
  const found = [JSON.stringify(first), JSON.stringify(current)].some(
    (s) => s.includes(active.key) || s.includes(active.body.keyProof),
  );
  assert.equal(found, false);
  console.log(
    'PASS a competing slot generation and wrong staged credential were refused; simultaneous executions committed once and replayed after removal of the key and host restart',
  );

  // Open a copy using the actual old binary in a read-only, networkless container with no engine
  // socket. Never let an old host manage the running installation during rollback verification.
  const previousHostProbe = `
    const fs=require('node:fs'), cp=require('node:child_process');
    const dir='/tmp/rollback'; fs.mkdirSync(dir,{mode:0o700});
    const file=dir+'/accounts.json'; fs.copyFileSync('/snapshot/accounts.json',file); fs.chmodSync(file,0o600);
    const before=fs.readFileSync(file);
    if(JSON.parse(before).version!==6) throw Error('fixture did not persist v6');
    const run=cp.spawnSync('personal-agent-host',['serve'],{encoding:'utf8',timeout:8000,env:{
      ...process.env,PERSONAL_AGENT_HOST_STATE_DIR:dir,PERSONAL_AGENT_HOST_BASE_DOMAIN:'isolated.example.test',
      PERSONAL_AGENT_HOST_TLS:'internal',PERSONAL_AGENT_HOST_UNIT_IMAGE:'synthetic:personal',
      PERSONAL_AGENT_HOST_ALLOW_CONTAINER:'true',PERSONAL_AGENT_HOST_GUARD_IMAGE:'synthetic:guard'}});
    if(run.status===0 || run.status===null || !/unsupported version/i.test(run.stderr+run.stdout)) throw Error('old host did not refuse v6');
    if (!before.equals(fs.readFileSync(file))) throw Error('old host changed protected state');
    process.stdout.write('refused-v6');
  `;
  assert.equal(
    docker([
      'run',
      '--rm',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--cap-drop',
      'ALL',
      '--mount',
      `type=volume,source=${state},target=/snapshot,readonly`,
      '--entrypoint',
      'node',
      oldHost,
      '-e',
      previousHostProbe,
    ]),
    'refused-v6',
  );
  verifyExisting();
  console.log(
    'PASS the 4291 host refused a copied v6 ledger unchanged; the original Personal code and conversation, independent service runs, containers and volumes survived',
  );
}
