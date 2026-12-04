import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TUniversalMessage } from '@robota-sdk/agent-core';
import { loadVolumeKey, seal, unseal } from './connector-secret.js';
import type { Connector, ConnectorBinding } from './config.js';

export interface Grant {
  tools: string[];
  revision: string;
  bearerToken?: string;
}
export type Status = 'running' | 'completed' | 'failed' | 'interrupted';
export interface Run {
  id: string;
  message: string;
  status: Status;
  response: string;
}
export class Store {
  private db: DatabaseSync;
  private readonly volumeKey: Buffer;
  constructor(
    dir: string,
    private readonly connectorTokens: Record<string, ConnectorBinding> = {},
  ) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dir, 'agent.sqlite'));
    this.db.exec(
      'PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; BEGIN EXCLUSIVE',
    );
    try {
      const version = this.db.prepare('PRAGMA user_version').get()?.user_version;
      if (version !== 0 && version !== 1) throw new Error('Unsupported agent state version');
      if (version === 0)
        this.db.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, history TEXT NOT NULL DEFAULT '[]');
        CREATE TABLE runs (sid TEXT NOT NULL REFERENCES sessions(id), id TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL, response TEXT NOT NULL DEFAULT '', PRIMARY KEY(sid,id));
        CREATE UNIQUE INDEX active_session ON runs (sid) WHERE status='running';
        CREATE TABLE grants (id TEXT PRIMARY KEY, definition TEXT NOT NULL, tools TEXT NOT NULL);
        PRAGMA user_version=1`);
      // The adjunct table leaves the original v1 transcript and grant layouts readable.
      this.db.exec(
        `CREATE TABLE IF NOT EXISTS connector_grants (id TEXT NOT NULL, definition TEXT NOT NULL, tools TEXT NOT NULL, revision TEXT NOT NULL, bearer BLOB, PRIMARY KEY(id,definition));
         CREATE TABLE IF NOT EXISTS connector_decisions (id TEXT PRIMARY KEY, revision TEXT NOT NULL);
         INSERT OR IGNORE INTO connector_grants SELECT id,definition,tools,hex(randomblob(16)),NULL FROM grants`,
      );
      if (
        !existsSync(join(dir, 'connector-key')) &&
        this.db.prepare('SELECT 1 FROM connector_grants WHERE bearer IS NOT NULL LIMIT 1').get()
      )
        throw new Error('Missing private connector key');
      this.volumeKey = loadVolumeKey(dir);
      this.db.exec("UPDATE runs SET status='interrupted' WHERE status='running'; COMMIT");
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close(): void {
    this.db.close();
  }
  create(id: string): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO sessions(id) VALUES(?)').run(id).changes === 1;
  }
  exists(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM sessions WHERE id=?').get(id);
  }
  history(id: string): TUniversalMessage[] {
    return JSON.parse(
      String(this.db.prepare('SELECT history FROM sessions WHERE id=?').get(id)?.history),
    );
  }
  runs(sid: string): Run[] {
    return this.db
      .prepare('SELECT id,message,status,response FROM runs WHERE sid=? ORDER BY rowid')
      .all(sid) as unknown as Run[];
  }
  run(sid: string, id: string): Run | undefined {
    return this.db
      .prepare('SELECT id,message,status,response FROM runs WHERE sid=? AND id=?')
      .get(sid, id) as unknown as Run | undefined;
  }
  start(sid: string, id: string, message: string): void {
    this.db
      .prepare("INSERT INTO runs(sid,id,message,status) VALUES(?,?,?,'running')")
      .run(sid, id, message);
  }
  finish(sid: string, id: string, response: string, history: TUniversalMessage[]): void {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('UPDATE sessions SET history=? WHERE id=?').run(JSON.stringify(history), sid);
      this.db
        .prepare(
          "UPDATE runs SET response=?,status='completed' WHERE sid=? AND id=? AND status='running'",
        )
        .run(response, sid, id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  fail(sid: string, id: string): void {
    this.db
      .prepare("UPDATE runs SET status='failed' WHERE sid=? AND id=? AND status='running'")
      .run(sid, id);
  }
  private staticToken(connector: Connector): string | undefined {
    const entry = Object.hasOwn(this.connectorTokens, connector.id)
      ? this.connectorTokens[connector.id]
      : undefined;
    return entry?.endpoint === connector.url ? entry.bearerToken : undefined;
  }
  private definition(connector: Connector): string {
    const token = this.staticToken(connector);
    return JSON.stringify([
      connector.url,
      [...connector.tools].sort(),
      token ? createHash('sha256').update(token).digest('hex') : null,
    ]);
  }
  grant(connector: Connector): Grant {
    const binding = this.definition(connector);
    const row = this.db
      .prepare('SELECT tools,revision,bearer FROM connector_grants WHERE id=? AND definition=?')
      .get(connector.id, binding);
    if (!row) return { tools: [], revision: '' };
    const revision = String(row.revision);
    const bearerToken =
      row.bearer instanceof Uint8Array
        ? unseal(this.volumeKey, JSON.stringify([connector.id, binding, revision]), row.bearer)
        : this.staticToken(connector);
    return { tools: JSON.parse(String(row.tools)), revision, bearerToken };
  }
  decision(id: string): string {
    const row = this.db.prepare('SELECT revision FROM connector_decisions WHERE id=?').get(id);
    return row ? String(row.revision) : 'initial';
  }
  changeGrant(
    id: string,
    expected: string,
    connector?: Connector,
    tools: string[] = [],
    bearerToken?: string,
  ): string | undefined {
    this.db.exec('BEGIN');
    try {
      if (this.decision(id) !== expected) {
        this.db.exec('ROLLBACK');
        return undefined;
      }
      const revision = randomUUID();
      if (!connector || !tools.length) {
        this.db.prepare('DELETE FROM grants WHERE id=?').run(id);
        this.db.prepare('DELETE FROM connector_grants WHERE id=?').run(id);
      } else {
        if (connector.id !== id) throw new Error('Connector binding mismatch');
        const binding = this.definition(connector);
        const sealed = bearerToken
          ? seal(this.volumeKey, JSON.stringify([id, binding, revision]), bearerToken)
          : null;
        this.db
          .prepare('INSERT OR REPLACE INTO connector_grants VALUES(?,?,?,?,?)')
          .run(id, binding, JSON.stringify([...tools].sort()), revision, sealed);
      }
      this.db.prepare('INSERT OR REPLACE INTO connector_decisions VALUES(?,?)').run(id, revision);
      this.db.exec('COMMIT');
      return revision;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
