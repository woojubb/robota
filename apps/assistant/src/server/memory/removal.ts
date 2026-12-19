/**
 * Deleting memories. The statements go at once; that the conversation follows is written down in the same
 * step, so that what could not be finished then is finished by the alarm.
 */
import { errorKind, numberOf, textOf } from '@robota-sdk/service-kit';

import type { IItem } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { ICallContext } from '../person/feature';
import type { IHost, IPorts } from '../person/ports';
import type { TBook } from './book';

export const REMOVAL_TABLES = [
  'CREATE TABLE memory_removals (id INTEGER PRIMARY KEY, turns TEXT NOT NULL, words INTEGER NOT NULL, at INTEGER NOT NULL)',
  // Who deleted last and when: a run of its own, or the person by hand.
  'CREATE TABLE memory_deletions (run TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID',
];

const BY_HAND = '';
/** Longer than any run waits for its answer. */
const DELETIONS_KEPT_MS = 2 * 86_400_000;

export type TRemoval = ReturnType<typeof createRemoval>;
type TTurns = Parameters<IPorts['thread']['hush']>[0];

export function createRemoval(core: ICore, ports: IPorts, host: IHost, book: TBook) {
  const { sql } = core;

  const wordsOf = (turns: readonly string[]): IItem[] =>
    ports.thread.ofTurns(turns).filter(({ who }) => who !== 'gone');

  /**
   * Which of the memories still have messages. One turn of each is looked at first, which is enough for nearly
   * all; the person may have removed the messages of that one.
   */
  function withWords(ids: readonly string[]): Set<string> {
    const found = new Set<string>();
    const look = (links: ReturnType<TBook['oneTurnOf']>): void => {
      if (links.length === 0) return;
      const left = new Set(
        wordsOf([...new Set(links.map(({ turn }) => turn))]).map(({ turn }) => turn),
      );
      for (const { memory, turn } of links) if (left.has(turn)) found.add(memory);
    };
    const first = book.oneTurnOf(ids);
    look(first);
    look(book.everyTurnOf(first.map(({ memory }) => memory).filter((id) => !found.has(id))));
    return found;
  }

  function finish(): number {
    let removed = 0;
    for (const row of sql.all('SELECT * FROM memory_removals ORDER BY id'))
      core.change(() => {
        const turns = JSON.parse(textOf(row, 'turns')) as TTurns;
        ports.thread.hush(turns);
        if (row['words'] === 1 && turns !== 'all') {
          removed += ports.thread.remove(wordsOf(turns).map(({ pos }) => pos));
          book.unlink(turns);
        }
        sql.run('DELETE FROM memory_removals WHERE id = ?', numberOf(row, 'id'));
      });
    return removed;
  }

  /** From now on, what another run knows may hold what went. */
  function wentBy(run: string): void {
    const now = core.now();
    sql.run('DELETE FROM memory_deletions WHERE at < ?', now - DELETIONS_KEPT_MS);
    sql.run(
      'INSERT INTO memory_deletions (run, at) VALUES (?, ?) ON CONFLICT (run) DO UPDATE SET at = excluded.at',
      run,
      now,
    );
  }

  const follow = (turns: TTurns, words: boolean): void =>
    sql.run(
      'INSERT INTO memory_removals (turns, words, at) VALUES (?, ?, ?)',
      JSON.stringify(turns),
      words ? 1 : 0,
      core.now(),
    );

  /** Returns how many messages went with them. `everything`: nothing that was said so far is read again. */
  function remove(
    ids: readonly string[],
    how: { words?: boolean; everything?: boolean; call?: ICallContext } = {},
  ): number {
    return core.change((change) => {
      const { words = false, everything = false, call } = how;
      // Who asks for it says once more what is to be forgotten.
      const turns = new Set([...book.turnsOf(ids), ...(call ? [call.turn] : [])]);
      book.drop(ids);
      wentBy(call?.run ?? BY_HAND);
      follow(everything ? 'all' : [...turns], words);
      for (const id of ids) ports.thread.refresh('memory', id);
      change.touch('memory');
      try {
        return finish();
      } catch (error) {
        host.log('failed', { what: 'messages of a memory', kind: errorKind(error) });
        return 0;
      }
    });
  }

  return {
    remove,
    finish,
    /** The person corrected a memory by hand: the old sentence went as if it was deleted. */
    correctedByHand: () => wentBy(BY_HAND),
    withWords,
    wordsOf: (ids: readonly string[]) => wordsOf(book.turnsOf(ids)),
    dueAt: (): number | undefined => {
      const row = sql.all('SELECT at FROM memory_removals ORDER BY at LIMIT 1')[0];
      return row && numberOf(row, 'at');
    },
    /**
     * A turn ended that rests on a memory which is gone meanwhile. What it says is not read again, also the
     * answer that is only being written down.
     */
    late(turn: string): void {
      ports.thread.hush([turn]);
      follow([turn], false);
    },
    /** The run was told what somebody else deleted since: it may not bring it back. */
    outdates: ({ run, startedAt }: ICallContext): boolean =>
      sql.all('SELECT 1 FROM memory_deletions WHERE at >= ? AND run <> ?', startedAt, run).length >
      0,
  };
}
