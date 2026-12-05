import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { ManagedOperationStore, type IManagedOperationBinding } from '../managed-operation-store';

const parents: string[] = [];
const stores: ManagedOperationStore[] = [];
function directory(): string {
  const root = mkdtempSync(join(tmpdir(), 'model-ops-'));
  parents.push(root);
  return join(root, 'model-operations');
}
function open(dir = directory()) {
  const store = new ManagedOperationStore(dir);
  stores.push(store);
  return store;
}
const bind: IManagedOperationBinding = {
  scope: 'synthetic-private-scope',
  credential: 'synthetic-account-credential',
  credentialGeneration: 'fake-generation-A',
  endpoint: 'https://private-relay.invalid/v1/chat/completions',
  model: 'synthetic-private-model',
  body: '{"messages":[{"content":"synthetic-private-prompt"}]}',
};
const moduleUrl = new URL('../managed-operation-store.ts', import.meta.url).href;
const child = `
  const {ManagedOperationStore} = await import(process.argv[1]);
  const [dir,id,action] = process.argv.slice(2);
  const store = new ManagedOperationStore(dir);
  try {
    store.admit(id,${JSON.stringify(bind)});
    if(action==='kill') process.kill(process.pid,'SIGKILL');
    store.finish(id,'completed');
    process.stdout.write('committed');
  } catch { process.stdout.write('rejected'); }
  finally { store.close(); }
`;
const childArgs = (dir: string, id: string, action: string) => [
  '--experimental-strip-types',
  '--input-type=module',
  '-e',
  child,
  moduleUrl,
  dir,
  id,
  action,
];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of parents.splice(0)) rmSync(root, { recursive: true, force: true });
});

it.runIf(process.platform === 'win32')(
  'rejects the managed ledger before changing any files on native Windows',
  () => {
    const dir = directory();
    const before = readdirSync(dirname(dir));
    expect(() => open(dir)).toThrow('unavailable on native Windows');
    expect(readdirSync(dirname(dir))).toEqual(before);
  },
);

describe.skipIf(process.platform === 'win32')('durable managed model operation ledger', () => {
  it('persists each independent identical call separately and never publishes raw binding data', () => {
    const dir = directory();
    const db = open(dir),
      a = randomUUID(),
      b = randomUUID();
    expect(db.admit(a, bind)).toMatchObject({ operationId: a, status: 'dispatched', attempts: 1 });
    const done = db.finish(a, 'completed');
    db.admit(b, bind);
    db.finish(b, 'completed');
    db.close();
    const resumed = open(dir);
    expect(resumed.inspect(a)).toEqual(done);
    expect(resumed.listUnresolved()).toEqual([]);
    expect(() => resumed.admit(a, bind)).toThrow();
    expect(() => resumed.finish(a, 'uncertain')).toThrow();
    const file = readFileSync(join(dir, 'operations.sqlite')).toString('latin1');
    for (const value of Object.values(bind)) {
      expect(file).not.toContain(String(value));
      expect(JSON.stringify(done)).not.toContain(String(value));
    }
    expect(Object.keys(done).sort()).toEqual([
      'attempts',
      'createdAt',
      'operationId',
      'status',
      'updatedAt',
    ]);
    for (const path of [
      dir,
      dir + '.identity',
      join(dir, 'identity.key'),
      join(dir, 'operations.sqlite'),
    ])
      expect(statSync(path).mode & 0o077).toBe(0);
  });

  it('requires an attested retry on the same live ID, exact bytes and credential generation', () => {
    const dir = directory(),
      db = open(dir),
      other = open(dir),
      a = randomUUID();
    db.admit(a, bind);
    expect(() => db.authorizeRetry(a, bind)).toThrow();
    db.markRetryable(a);
    for (const changed of [
      { ...bind, scope: 'another' },
      { ...bind, credential: 'another' },
      { ...bind, credentialGeneration: 'another' },
      { ...bind, endpoint: 'https://other.invalid' },
      { ...bind, model: 'another' },
      { ...bind, body: bind.body + ' ' },
    ])
      expect(() => db.authorizeRetry(a, changed)).toThrow();
    expect(() => other.authorizeRetry(a, bind)).toThrow();
    expect(db.inspect(a)).toMatchObject({ status: 'retryable', attempts: 1 });
    expect(db.authorizeRetry(a, { ...bind, body: Buffer.from(bind.body as string) })).toMatchObject(
      { status: 'dispatched', attempts: 2 },
    );
    db.markRetryable(a);
    expect(() => db.authorizeRetry(a, bind)).toThrow();
    const unresolved = db.finish(a, 'uncertain');
    expect(db.listUnresolved()).toEqual([unresolved]);
    expect(() =>
      db.admit(randomUUID(), { ...bind, scope: 'another', credential: 'rotated' }),
    ).toThrow();
  });

  it('preserves abandoned retryable and partial replies after reopen regardless of new IDs, scopes or credentials', () => {
    for (const state of ['retryable', 'uncertain'] as const) {
      const dir = directory(),
        db = open(dir),
        id = randomUUID();
      db.admit(id, bind);
      const expected = state === 'uncertain' ? db.finish(id, state) : db.markRetryable(id);
      db.close();
      const reader = open(dir);
      expect(reader.inspect(id)).toEqual(expected);
      expect(() => reader.authorizeRetry(id, bind)).toThrow();
      expect(() =>
        reader.admit(randomUUID(), { ...bind, scope: 'new', credential: 'rotated' }),
      ).toThrow();
    }
  });

  it('atomically consumes exact, ordered live tool results with the next call and fences incomplete tools', () => {
    const dir = directory(),
      db = open(dir),
      id = randomUUID();
    const tools = ['tool-private-A', 'tool-private-B'];
    db.admit(id, bind);
    const pending = db.finish(id, 'tool_pending', tools);
    const next = randomUUID();
    for (const toolIds of [[], [tools[0]], tools.toReversed(), [tools[0], tools[0]]])
      expect(() => db.admit(next, bind, { operationId: id, toolIds })).toThrow();
    for (const change of [
      { scope: 'different' },
      { model: 'different' },
      { credential: 'different' },
    ])
      expect(() =>
        db.admit(next, { ...bind, ...change }, { operationId: id, toolIds: tools }),
      ).toThrow();
    expect(db.inspect(id)).toEqual(pending);
    expect(db.inspect(next)).toBeUndefined();
    expect(() => db.admit(next, { ...bind, scope: 'fresh' })).toThrow();
    expect(() => open(dir).admit(next, bind, { operationId: id, toolIds: tools })).toThrow();
    expect(
      db.admit(next, { ...bind, body: 'tool results' }, { operationId: id, toolIds: tools }),
    ).toMatchObject({ operationId: next, status: 'dispatched' });
    expect(db.inspect(id)?.status).toBe('completed');
    expect(() => db.admit(randomUUID(), bind, { operationId: id, toolIds: tools })).toThrow();
    expect(db.finish(next, 'completed').operationId).toBe(next);
    expect(readFileSync(join(dir, 'operations.sqlite')).toString('latin1')).not.toContain(tools[0]);
  });

  it('permits independent live scopes and rolls back tool continuation admission when another outcome is unknown', () => {
    const dir = directory(),
      a = open(dir),
      b = open(dir),
      first = randomUUID(),
      second = randomUUID();
    a.admit(first, bind);
    expect(() => b.admit(second, bind)).toThrow();
    b.admit(second, { ...bind, scope: 'other' });
    a.finish(first, 'tool_pending', ['tool-A']);
    b.finish(second, 'uncertain');
    const next = randomUUID();
    expect(() => a.admit(next, bind, { operationId: first, toolIds: ['tool-A'] })).toThrow();
    expect(a.inspect(first)?.status).toBe('tool_pending');
    expect(a.inspect(next)).toBeUndefined();
  });

  it('quarantines an ambiguous storage write even when another client is still in this process', () => {
    const dir = directory();
    const writer = open(dir);
    const observer = open(dir);
    const first = randomUUID();
    writer.admit(first, bind);
    const fixtureDb = new DatabaseSync(join(dir, 'operations.sqlite'));
    try {
      fixtureDb.exec(
        "CREATE TRIGGER fixture_failure BEFORE UPDATE ON operations BEGIN SELECT RAISE(ABORT, 'fixture detail'); END",
      );
    } finally {
      fixtureDb.close();
    }
    expect(() => writer.finish(first, 'uncertain')).toThrow(
      'Cannot durably update model operation storage',
    );
    expect(observer.inspect(first)?.status).toBe('dispatched');
    expect(() => observer.admit(randomUUID(), { ...bind, scope: 'other' })).toThrow('unresolved');
    expect(() => writer.finish(first, 'completed')).toThrow('unavailable');
  });

  it('cannot consume abandoned tool work after restart even with the original tool IDs', () => {
    const dir = directory();
    const writer = open(dir);
    const first = randomUUID();
    const next = randomUUID();
    const toolIds = ['private-read'];
    writer.admit(first, bind);
    const pending = writer.finish(first, 'tool_pending', toolIds);
    writer.close();
    const reopened = open(dir);
    expect(() => reopened.admit(next, bind, { operationId: first, toolIds })).toThrow();
    expect(() => reopened.admit(next, { ...bind, scope: 'new' })).toThrow();
    expect(reopened.listUnresolved()).toEqual([pending]);
    expect(reopened.inspect(next)).toBeUndefined();
  });

  it('preserves the pre-POST dispatch fence after real process death even for a fresh execution', () => {
    const dir = directory(),
      id = randomUUID();
    const result = spawnSync(process.execPath, childArgs(dir, id, 'kill'), { encoding: 'utf8' });
    expect(result.signal, result.stderr).toBe('SIGKILL');
    const db = open(dir);
    expect(db.inspect(id)).toMatchObject({ operationId: id, status: 'dispatched', attempts: 1 });
    expect(() => db.admit(randomUUID(), { ...bind, scope: 'new execution' })).toThrow();
    expect(() => db.finish(id, 'completed')).toThrow();
  });

  it('serializes separate writers with the same new identity without duplicate admission', async () => {
    const dir = directory(),
      id = randomUUID();
    // Admit against the same initially absent ledger from two independent Node processes.
    const results = await Promise.all([
      promisify(execFile)(process.execPath, childArgs(dir, id, 'complete')),
      promisify(execFile)(process.execPath, childArgs(dir, id, 'complete')),
    ]);
    expect(results.map((result) => result.stdout).sort()).toEqual(['committed', 'rejected']);
    expect(open(dir).inspect(id)).toMatchObject({ status: 'completed', attempts: 1 });
  });

  it('refuses missing or substituted required state without replacing it', () => {
    for (const file of [
      'identity.key',
      'operations.sqlite',
      'anchor',
      'whole-dir',
      'altered-key',
      'altered-anchor',
      'unsafe-mode',
    ]) {
      const dir = directory(),
        db = open(dir);
      db.admit(randomUUID(), bind);
      db.close();
      if (file === 'anchor') unlinkSync(dir + '.identity');
      else if (file === 'whole-dir') renameSync(dir, dir + '.saved');
      else if (file === 'altered-key')
        writeFileSync(join(dir, 'identity.key'), Buffer.alloc(32, 1));
      else if (file === 'altered-anchor') writeFileSync(dir + '.identity', '0'.repeat(64));
      else if (file === 'unsafe-mode') chmodSync(join(dir, 'operations.sqlite'), 0o644);
      else unlinkSync(join(dir, file));
      expect(() => open(dir)).toThrow('Cannot open private model operation storage');
      if (file === 'whole-dir') expect(existsSync(dir)).toBe(false);
    }
  });
});
