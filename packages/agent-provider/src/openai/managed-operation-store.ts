import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

export interface IManagedOperationBinding {
  scope: string;
  credential: string;
  credentialGeneration?: string;
  endpoint: string;
  model: string;
  body: string | Uint8Array;
}
export type ManagedOperationStatus =
  'dispatched' | 'retryable' | 'tool_pending' | 'uncertain' | 'completed';
export interface IManagedOperationReceipt {
  operationId: string;
  status: ManagedOperationStatus;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}
export interface IManagedToolContinuation {
  operationId: string;
  toolIds: readonly string[];
}
interface IOperation extends IManagedOperationReceipt {
  scope: string;
  authority: string;
  body: string;
  owner: string;
  toolProof: string | null;
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const DB = 'operations.sqlite';
const KEY = 'identity.key';
const UNRESOLVED = "('dispatched','retryable','uncertain','tool_pending')";
const LIVE_OWNERS = new Set<string>();
const MAX_OPERATIONS = 1_000_000;
const MAX_ATTEMPTS = 2;

class ManagedOperationRefusal extends Error {}

function refuse(message: string): never {
  throw new ManagedOperationRefusal(message);
}
function validId(id: string): void {
  if (typeof id !== 'string' || !UUID.test(id)) refuse('Invalid model operation ID');
}
function notFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}
function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (notFound(error)) return false;
    throw error;
  }
}
function privatePath(path: string, directory = false): void {
  const info = lstatSync(path);
  if (
    (directory ? !info.isDirectory() : !info.isFile()) ||
    (info.mode & 0o077) !== 0 ||
    (process.getuid && info.uid !== process.getuid())
  )
    refuse('Unsafe model operation storage');
}
function syncDir(path: string): void {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function privateFile(path: string, contents: string | Buffer): void {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, contents);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = run();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* A failed commit can already have ended the transaction. */
    }
    throw error;
  }
}
function connect(path: string): DatabaseSync {
  // Loaded only for this opt-in ledger, so the shared Node entry point works without SQLite.
  const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
  const db = new Database(path);
  try {
    // EXTRA also syncs the directory when SQLite removes its rollback journal.
    db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=EXTRA; PRAGMA trusted_schema=OFF');
    if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete')
      refuse('Unsupported model operation storage');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function install(directory: string): void {
  const parent = dirname(directory);
  const temp = mkdtempSync(join(parent, '.model-operations-'));
  try {
    chmodSync(temp, 0o700);
    const key = randomBytes(32);
    privateFile(join(temp, KEY), key);
    privateFile(join(temp, DB), '');
    const db = connect(join(temp, DB));
    try {
      transaction(db, () => {
        db.exec(`
          CREATE TABLE ledger (singleton INTEGER PRIMARY KEY CHECK(singleton=1),
            identity TEXT NOT NULL, anchored INTEGER NOT NULL CHECK(anchored IN (0,1)));
          CREATE TABLE operations (operationId TEXT PRIMARY KEY NOT NULL, scope TEXT NOT NULL,
            authority TEXT NOT NULL, body TEXT NOT NULL, owner TEXT NOT NULL, toolProof TEXT,
            status TEXT NOT NULL CHECK(status IN ('dispatched','retryable','tool_pending','uncertain','completed')),
            attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 2), createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
          CREATE INDEX unresolved ON operations(status) WHERE status IN ${UNRESOLVED};
          PRAGMA user_version=1`);
        db.prepare('INSERT INTO ledger VALUES(1,?,0)').run(
          createHash('sha256').update(key).digest('hex'),
        );
      });
    } finally {
      db.close();
    }
    syncDir(temp);
    try {
      renameSync(temp, directory);
    } catch (error) {
      // A racing initializer can only win by installing a complete, nonempty directory.
      if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw error;
    }
    syncDir(parent);
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}

function anchor(identity: string, path: string): void {
  if (!present(path)) {
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
      privateFile(temp, identity);
      try {
        linkSync(temp, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    } finally {
      if (present(temp)) unlinkSync(temp);
    }
  }
  privatePath(path);
  if (readFileSync(path, 'utf8') !== identity) refuse('Model operation storage identity changed');
  syncDir(dirname(path));
}
function openLedger(directory: string): { db: DatabaseSync; key: Buffer } {
  if (!isAbsolute(directory) || resolve(directory) === dirname(resolve(directory)))
    refuse('Invalid model operation directory');
  const dir = resolve(directory);
  const anchorPath = dir + '.identity';
  if (present(dir)) privatePath(dir, true);
  const empty = () => !present(dir) || readdirSync(dir).length === 0;
  if (empty()) {
    if (!present(anchorPath)) install(dir);
    // A concurrent initializer can publish the whole directory and anchor between reads.
    else if (empty()) refuse('Missing established model operation storage');
  }
  privatePath(dir, true);
  for (const file of [DB, KEY]) privatePath(join(dir, file));
  // SQLite may need to recover a hot journal after process death.
  for (const suffix of ['-journal', '-wal', '-shm']) {
    const file = join(dir, DB + suffix);
    try {
      privatePath(file);
    } catch (error) {
      if (!notFound(error)) throw error;
    }
  }
  const key = readFileSync(join(dir, KEY));
  if (key.length !== 32) refuse('Invalid model operation storage identity');
  const identity = createHash('sha256').update(key).digest('hex');
  const db = connect(join(dir, DB));
  try {
    transaction(db, () => {
      const meta = db.prepare('SELECT identity,anchored FROM ledger WHERE singleton=1').get();
      if (
        db.prepare('PRAGMA user_version').get()?.user_version !== 1 ||
        meta?.identity !== identity
      )
        refuse('Invalid model operation storage identity');
      if (meta.anchored === 1) {
        privatePath(anchorPath);
        if (readFileSync(anchorPath, 'utf8') !== identity)
          refuse('Model operation storage identity changed');
      } else {
        if (meta.anchored !== 0 || db.prepare('SELECT 1 FROM operations LIMIT 1').get())
          refuse('Invalid model operation initialization');
        anchor(identity, anchorPath);
        db.exec('UPDATE ledger SET anchored=1 WHERE singleton=1');
      }
    });
    return { db, key };
  } catch (error) {
    db.close();
    throw error;
  }
}

function receipt(row: IOperation): IManagedOperationReceipt {
  const { operationId, status, attempts, createdAt, updatedAt } = row;
  return { operationId, status, attempts, createdAt, updatedAt };
}

/** Node-only per-instance ledger. No time-based lease may transfer unfinished remote work. */
export class ManagedOperationStore {
  private readonly db: DatabaseSync;
  private readonly key: Buffer;
  private readonly owner = randomUUID();
  private closed = false;
  private quarantined = false;

  constructor(directory: string) {
    // This ledger requires POSIX permission bits and durable directory fsync.
    if (process.platform === 'win32')
      throw new Error(
        'Managed model operations require a POSIX filesystem and are unavailable on native Windows',
      );
    // The declared module type assumes a runtime where node:sqlite is enabled.
    if ((process.getBuiltinModule('node:sqlite') as object | undefined) === undefined)
      throw new Error('Managed model operations require Node.js with node:sqlite (22.13 or newer)');
    try {
      const ledger = openLedger(directory);
      this.db = ledger.db;
      this.key = ledger.key;
    } catch {
      throw new Error('Cannot open private model operation storage');
    }
    LIVE_OWNERS.add(this.owner);
  }

  private change<T>(run: () => T): T {
    if (this.closed || this.quarantined) refuse('Model operation storage is unavailable');
    try {
      return transaction(this.db, run);
    } catch (error) {
      if (error instanceof ManagedOperationRefusal) throw error;
      // A lost ledger write can leave a dispatched row while its request outcome is unknown.
      this.quarantined = true;
      LIVE_OWNERS.delete(this.owner);
      throw new Error('Cannot durably update model operation storage');
    }
  }
  private digest(domain: string, value: string | Uint8Array): string {
    return createHmac('sha256', this.key).update(domain).update('\0').update(value).digest('hex');
  }
  private binding(input: IManagedOperationBinding) {
    if (
      !input ||
      ![input.scope, input.credential, input.endpoint, input.model].every(
        (value) => typeof value === 'string' && value.length > 0,
      ) ||
      (input.credentialGeneration !== undefined &&
        (typeof input.credentialGeneration !== 'string' || !input.credentialGeneration)) ||
      (typeof input.body !== 'string' && !(input.body instanceof Uint8Array))
    )
      refuse('Invalid model operation binding');
    return {
      scope: this.digest('scope', input.scope),
      authority: this.digest(
        'authority',
        JSON.stringify([
          input.credential,
          input.credentialGeneration ?? null,
          input.endpoint,
          input.model,
        ]),
      ),
      body: this.digest('body', input.body),
    };
  }
  private tools(ids: readonly string[] | undefined): string {
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 256 ||
      !ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 1024) ||
      new Set(ids).size !== ids.length
    )
      refuse('Invalid model tool continuation');
    return this.digest('ordered-tool-calls', JSON.stringify(ids));
  }
  private row(id: string): IOperation | undefined {
    return this.db.prepare('SELECT * FROM operations WHERE operationId=?').get(id) as unknown as
      IOperation | undefined;
  }
  private own(id: string): IOperation {
    validId(id);
    const row = this.row(id);
    if (!row || row.owner !== this.owner) refuse('Model operation has no live ownership');
    return row;
  }
  private update(
    row: IOperation,
    status: ManagedOperationStatus,
    attempts = row.attempts,
    toolProof: string | null = null,
  ): IManagedOperationReceipt {
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE operations SET status=?,attempts=?,toolProof=?,updatedAt=? WHERE operationId=?',
      )
      .run(status, attempts, toolProof, updatedAt, row.operationId);
    return receipt({ ...row, status, attempts, updatedAt });
  }

  admit(
    id: string,
    input: IManagedOperationBinding,
    previous?: IManagedToolContinuation,
  ): IManagedOperationReceipt {
    validId(id);
    const { scope, authority, body } = this.binding(input);
    return this.change(() => {
      if (this.row(id)) refuse('Model operation ID already recorded');
      const count = this.db.prepare('SELECT COUNT(*) AS n FROM operations').get();
      if (Number(count?.n) >= MAX_OPERATIONS) refuse('Model operation history is full');
      if (previous) {
        const prior = this.own(previous.operationId);
        if (
          prior.status !== 'tool_pending' ||
          prior.scope !== scope ||
          prior.authority !== authority ||
          prior.toolProof !== this.tools(previous.toolIds)
        )
          refuse('Model tool continuation does not match');
        this.update(prior, 'completed');
      }
      const active = this.db
        .prepare(`SELECT scope,owner,status FROM operations WHERE status IN ${UNRESOLVED}`)
        .all();
      for (const row of active) {
        if (
          row.scope === scope ||
          !LIVE_OWNERS.has(String(row.owner)) ||
          row.status === 'uncertain' ||
          (row.status === 'tool_pending' && !previous)
        )
          refuse('Earlier model operation remains unresolved');
      }
      const now = new Date().toISOString();
      this.db
        .prepare(
          "INSERT INTO operations(operationId,scope,authority,body,owner,status,attempts,createdAt,updatedAt) VALUES(?,?,?,?,?,'dispatched',1,?,?)",
        )
        .run(id, scope, authority, body, this.owner, now, now);
      return { operationId: id, status: 'dispatched', attempts: 1, createdAt: now, updatedAt: now };
    });
  }

  /** The caller verified the authenticated relay attestation for this exact attempt. */
  markRetryable(id: string): IManagedOperationReceipt {
    return this.change(() => {
      const row = this.own(id);
      if (row.status !== 'dispatched') refuse('Model operation cannot accept a retry attestation');
      return this.update(row, 'retryable');
    });
  }
  authorizeRetry(id: string, input: IManagedOperationBinding): IManagedOperationReceipt {
    const { scope, authority, body } = this.binding(input);
    return this.change(() => {
      const row = this.own(id);
      if (
        row.status !== 'retryable' ||
        row.attempts >= MAX_ATTEMPTS ||
        row.scope !== scope ||
        row.authority !== authority ||
        row.body !== body
      )
        refuse('Model operation retry not authorized');
      return this.update(row, 'dispatched', row.attempts + 1);
    });
  }
  finish(
    id: string,
    status: 'completed' | 'tool_pending' | 'uncertain',
    toolIds?: readonly string[],
  ): IManagedOperationReceipt {
    return this.change(() => {
      const row = this.own(id);
      if (row.status !== 'dispatched' && !(status === 'uncertain' && row.status === 'retryable'))
        refuse('Model operation cannot change its outcome');
      if (
        !['completed', 'tool_pending', 'uncertain'].includes(status) ||
        (status !== 'tool_pending' && toolIds !== undefined)
      )
        refuse('Invalid model operation outcome');
      return this.update(
        row,
        status,
        row.attempts,
        status === 'tool_pending' ? this.tools(toolIds) : null,
      );
    });
  }
  inspect(id: string): IManagedOperationReceipt | undefined {
    validId(id);
    const row = this.row(id);
    return row && receipt(row);
  }
  listUnresolved(): IManagedOperationReceipt[] {
    const rows = this.db
      .prepare(`SELECT * FROM operations WHERE status IN ${UNRESOLVED} ORDER BY rowid`)
      .all();
    return (rows as unknown as IOperation[]).map(receipt);
  }
  close(): void {
    if (this.closed) return;
    this.db.close();
    this.closed = true;
    LIVE_OWNERS.delete(this.owner);
    this.key.fill(0);
  }
}
