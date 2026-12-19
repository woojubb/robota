/** The memories themselves: statements on the pages of the wiki, and the turns they were said or used in. */
import {
  KNOWLEDGE_SCHEMA,
  KnowledgeWikiSync,
  createSqlKnowledgeStore,
  type IClaim,
  type IWikiPage,
  type TPageKind,
} from '@robota-sdk/knowledge-wiki';
import { textOf } from '@robota-sdk/service-kit';

import {
  LIMITS,
  MEMORY_TOPICS,
  type IMemoryInput,
  type IMemoryView,
  type TMemoryTopic,
} from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse } from '../person/feature';
import { isSecret } from './judge';

export const BOOK_TABLES = [
  ...KNOWLEDGE_SCHEMA,
  `CREATE TABLE memory_turns (memory TEXT NOT NULL, turn TEXT NOT NULL,
    how TEXT NOT NULL CHECK (how IN ('noted', 'used')), PRIMARY KEY (memory, turn, how)) WITHOUT ROWID`,
  'CREATE INDEX memory_turns_turn ON memory_turns (turn)',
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
    refuses: isSecret,
    now: () => new Date(core.now()),
    newId: () => core.newId(),
  });

  /** By topic and name, and in the order in which they were made. */
  const all = (): TMemory[] =>
    wiki
      .pages()
      .flatMap((page) => page.claims.map((claim) => memoryOf(page, claim)))
      .sort((a, b) => MEMORY_TOPICS.indexOf(a.about) - MEMORY_TOPICS.indexOf(b.about));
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
    const { claimId } = wiki.remember({
      pageId: pageIdOf(input),
      pageTitle: input.name ?? input.about,
      kind: KINDS[input.about],
      claim: input.text,
      source: { origin: 'owner', ...(turn === undefined ? {} : { sessionId: turn }) },
    });
    if (turn !== undefined) link(claimId, turn, 'noted');
    return claimId;
  }

  return {
    all,
    get,
    link,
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
      this.drop([old]);
      return id;
    },
    /** Takes statements out with their part of the log and what links them to turns. */
    drop(ids: readonly string[]): void {
      wiki.forget({ claimIds: ids });
      sql.run(`DELETE FROM memory_turns WHERE memory ${AMONG}`, JSON.stringify(ids));
    },
    turnsOf: (ids: readonly string[]): string[] =>
      sql
        .all(`SELECT DISTINCT turn FROM memory_turns WHERE memory ${AMONG}`, JSON.stringify(ids))
        .map((row) => textOf(row, 'turn')),
    unlink(turns: readonly string[]): void {
      sql.run(`DELETE FROM memory_turns WHERE turn ${AMONG}`, JSON.stringify(turns));
    },
    /** Which of these were said or used in some turn. */
    linked: (ids: readonly string[]): Set<string> =>
      new Set(
        sql
          .all(
            'SELECT value FROM json_each(?) WHERE EXISTS (SELECT 1 FROM memory_turns WHERE memory = value)',
            JSON.stringify(ids),
          )
          .map((row) => textOf(row, 'value')),
      ),
  };
}
