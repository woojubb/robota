/** A knowledge store in SQLite: a row for each page, as the file store keeps a file for each, and the log. */
import { textOf, type ISql, type TRow } from '@robota-sdk/service-kit';

import type { IKnowledgeStoreSync, IWikiLogEntry, IWikiPage } from './types.js';

/** The tables of the store. An app makes them in a step of its own schema. */
export const KNOWLEDGE_SCHEMA: readonly string[] = [
  'CREATE TABLE wiki_pages (id TEXT PRIMARY KEY, page TEXT NOT NULL)',
  'CREATE TABLE wiki_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, entry TEXT NOT NULL)',
];

const pageOf = (row: TRow): IWikiPage => JSON.parse(textOf(row, 'page')) as IWikiPage;
const entryOf = (row: TRow): IWikiLogEntry => JSON.parse(textOf(row, 'entry')) as IWikiLogEntry;

/** Keeps the last `logEntries` of the log. Whoever writes decides what commits together. */
export function createSqlKnowledgeStore(
  sql: ISql,
  options: { readonly logEntries: number },
): IKnowledgeStoreSync {
  return {
    listPages: () => sql.all('SELECT page FROM wiki_pages ORDER BY id').map(pageOf),
    getPage: (id) => sql.all('SELECT page FROM wiki_pages WHERE id = ?', id).map(pageOf)[0],
    putPage: (page) =>
      sql.run(
        'INSERT INTO wiki_pages (id, page) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET page = excluded.page',
        page.id,
        JSON.stringify(page),
      ),
    deletePage: (id) => sql.run('DELETE FROM wiki_pages WHERE id = ?', id),
    appendLog(entry) {
      sql.run('INSERT INTO wiki_log (entry) VALUES (?)', JSON.stringify(entry));
      sql.run(
        'DELETE FROM wiki_log WHERE seq <= (SELECT MAX(seq) FROM wiki_log) - ?',
        options.logEntries,
      );
    },
    readLog: (limit) =>
      sql.all('SELECT entry FROM wiki_log ORDER BY seq DESC LIMIT ?', limit).map(entryOf),
    rewriteLog(keep) {
      for (const row of sql.all('SELECT seq, entry FROM wiki_log'))
        if (!keep(entryOf(row))) sql.run('DELETE FROM wiki_log WHERE seq = ?', row['seq'] ?? null);
    },
  };
}
