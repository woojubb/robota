/** The memories themselves: statements on the pages of the wiki, and the turns they were said or used in. */
import {
  KNOWLEDGE_SCHEMA,
  KnowledgeWikiSync,
  WikiRefusedError,
  carriesSecretValue,
  createSqlKnowledgeStore,
  type IClaim,
  type IWikiPage,
  type TPageKind,
} from '@robota-sdk/knowledge-wiki';
import { numberOf, textOf } from '@robota-sdk/service-kit';

import {
  LIMITS,
  MEMORY_TOPICS,
  type IMemoryInput,
  type IMemoryView,
  type TMemoryTopic,
} from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse } from '../person/feature';

export const BOOK_TABLES = [
  ...KNOWLEDGE_SCHEMA,
  `CREATE TABLE memory_turns (memory TEXT NOT NULL, turn TEXT NOT NULL,
    how TEXT NOT NULL CHECK (how IN ('noted', 'used')), PRIMARY KEY (memory, turn, how)) WITHOUT ROWID`,
  'CREATE INDEX memory_turns_turn ON memory_turns (turn)',
  // What stands in the place of a corrected one: a run under way still knows the old id.
  'CREATE TABLE memory_corrected (old TEXT PRIMARY KEY, now TEXT NOT NULL) WITHOUT ROWID',
  'CREATE INDEX memory_corrected_now ON memory_corrected (now)',
];

export type TMemory = Omit<IMemoryView, 'words'>;
export type TBook = ReturnType<typeof createBook>;

const LOG_ENTRIES = 500;
const KINDS: Readonly<Record<TMemoryTopic, TPageKind>> = {
  me: 'persona',
  routine: 'procedure',
  person: 'person',
  place: 'place',
  other: 'topic',
};
/** The many as one parameter: the database takes only so many of them. */
const AMONG = 'IN (SELECT value FROM json_each(?))';

export const isNamed = (about: TMemoryTopic): about is 'person' | 'place' =>
  about === 'person' || about === 'place';

/** The sentence with whom it is about, when it does not say so itself. */
export const sentenceOf = ({ name, text }: Pick<TMemory, 'name' | 'text'>): string =>
  name === undefined || text.toLowerCase().includes(name.toLowerCase()) ? text : `${name}, ${text}`;

/** One page for each name, however it is spaced or written; a person and a place may share it. */
function pageIdOf({ about, name }: IMemoryInput): string {
  if (!isNamed(about) || name === undefined) return about;
  const plain = name.normalize('NFKC').toLowerCase();
  return `${about}:${plain.replace(/[^\p{L}\p{N}]+/gu, '') || plain}`;
}

function memoryOf(page: IWikiPage, { id, text, source }: IClaim): TMemory {
  const about = MEMORY_TOPICS.find((topic) => KINDS[topic] === page.kind) ?? 'other';
  return {
    id,
    text,
    about,
    ...(isNamed(about) ? { name: page.title } : {}),
    from: source.sessionId === undefined ? 'written' : 'talk',
    at: source.at,
  };
}

export function createBook(core: ICore) {
  const { sql } = core;
  const wiki = new KnowledgeWikiSync({
    store: createSqlKnowledgeStore(sql, { logEntries: LOG_ENTRIES }),
    refuses: carriesSecretValue,
    now: () => new Date(core.now()),
    newId: () => core.newId(),
  });

  /** What was read last, and the last entry of the log then: every change of the wiki writes one. */
  let read: { entry: number; memories: readonly TMemory[] } | undefined;

  /** By topic and name, and in the order in which they were made. */
  function all(): readonly TMemory[] {
    const entry = numberOf(sql.all('SELECT MAX(seq) AS seq FROM wiki_log')[0] ?? {}, 'seq');
    if (read?.entry !== entry) {
      const memories = wiki
        .pages()
        .flatMap((page) => page.claims.map((claim) => memoryOf(page, claim)))
        .sort((a, b) => MEMORY_TOPICS.indexOf(a.about) - MEMORY_TOPICS.indexOf(b.about));
      read = { entry, memories };
    }
    return read.memories;
  }
  const get = (id: string): TMemory | undefined => all().find((memory) => memory.id === id);

  function link(memory: string, turn: string, how: 'noted' | 'used'): void {
    sql.run(
      'INSERT OR IGNORE INTO memory_turns (memory, turn, how) VALUES (?, ?, ?)',
      memory,
      turn,
      how,
    );
  }

  function file(input: IMemoryInput, turn: string | undefined): string {
    // "Door PIN" and "4821" are harmless one by one.
    if (carriesSecretValue(`${input.name ?? ''} ${input.text}`))
      throw new WikiRefusedError('secret', 'The name and the text together tell a secret');
    const { claimId } = wiki.remember({
      pageId: pageIdOf(input),
      pageTitle: input.name ?? input.about,
      kind: KINDS[input.about],
      claim: input.text,
      source: { origin: 'owner', ...(turn === undefined ? {} : { sessionId: turn }) },
    });
    // A change that is taken back gives its number in the log to the next one.
    read = undefined;
    if (turn !== undefined) link(claimId, turn, 'noted');
    return claimId;
  }

  /** Takes statements out with their part of the log and what links them to turns. */
  function drop(ids: readonly string[]): void {
    const which = JSON.stringify(ids);
    wiki.forget({ claimIds: ids });
    read = undefined;
    sql.run(`DELETE FROM memory_turns WHERE memory ${AMONG}`, which);
    sql.run(`DELETE FROM memory_corrected WHERE now ${AMONG}`, which);
  }

  const links = (rows: ReturnType<typeof sql.all>) =>
    rows
      .filter((row) => row['turn'] !== null)
      .map((row) => ({ memory: textOf(row, 'memory'), turn: textOf(row, 'turn') }));

  return {
    all,
    get,
    link,
    drop,
    /** The memory behind an id, also when it was corrected since. */
    current(id: string): string | undefined {
      if (get(id)) return id;
      const row = sql.all('SELECT now FROM memory_corrected WHERE old = ?', id)[0];
      return row && textOf(row, 'now');
    },
    add(input: IMemoryInput, turn?: string): string {
      if (all().length >= LIMITS.memories) refuse('full');
      return file(input, turn);
    },
    /** The new statement takes the place of the old one, and the turns of the old one with it. */
    correct(old: string, input: IMemoryInput, turn?: string): string {
      const id = file(input, turn);
      if (id === old) return id;
      sql.run(
        'INSERT OR IGNORE INTO memory_turns (memory, turn, how) SELECT ?, turn, how FROM memory_turns WHERE memory = ?',
        id,
        old,
      );
      sql.run('UPDATE memory_corrected SET now = ? WHERE now = ?', id, old);
      drop([old]);
      sql.run('INSERT INTO memory_corrected (old, now) VALUES (?, ?)', old, id);
      return id;
    },
    turnsOf: (ids: readonly string[]): string[] =>
      sql
        .all(`SELECT DISTINCT turn FROM memory_turns WHERE memory ${AMONG}`, JSON.stringify(ids))
        .map((row) => textOf(row, 'turn')),
    /** Whether another memory was kept in that very turn: its messages are that one's. */
    keptAnother: (turn: string, memory: string): boolean =>
      sql.all(
        "SELECT 1 FROM memory_turns WHERE turn = ? AND how = 'noted' AND memory <> ? LIMIT 1",
        turn,
        memory,
      ).length > 0,
    unlink(turns: readonly string[]): void {
      sql.run(`DELETE FROM memory_turns WHERE turn ${AMONG}`, JSON.stringify(turns));
    },
    /** One turn of each, whichever it is. */
    oneTurnOf: (ids: readonly string[]) =>
      links(
        sql.all(
          `SELECT value AS memory, (SELECT turn FROM memory_turns WHERE memory = value LIMIT 1) AS turn
           FROM json_each(?)`,
          JSON.stringify(ids),
        ),
      ),
    everyTurnOf: (ids: readonly string[]) =>
      links(
        sql.all(
          `SELECT DISTINCT memory, turn FROM memory_turns WHERE memory ${AMONG}`,
          JSON.stringify(ids),
        ),
      ),
  };
}
