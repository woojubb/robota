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

export function createRemoval(core: ICore, ports: IPorts, host: IHost, book: TBook) {
  const { sql } = core;

  const wordsOf = (turns: readonly string[]): IItem[] =>
    ports.thread.ofTurns(turns).filter(({ who }) => who !== 'gone');

  /**
   * Every turn that can still be read, and the one that is being answered. What the assistant said outside a
   * turn, such as a reminder, has no name by which it could be hidden.
   */
  function turnsSoFar(): string[] {
    const said = ports.thread.find([''], Number.MAX_SAFE_INTEGER);
    const turns = said.map(({ pos }) => ports.thread.item(pos)?.turn);
    return [...new Set([...turns, ports.turns.view()?.id].filter((turn) => turn !== undefined))];
  }

  function finish(): number {
    let removed = 0;
    for (const row of sql.all('SELECT * FROM memory_removals ORDER BY id'))
      core.change(() => {
        const turns = JSON.parse(textOf(row, 'turns')) as string[];
        ports.thread.hush(turns);
        if (row['words'] === 1) {
          removed += ports.thread.remove(wordsOf(turns).map(({ pos }) => pos));
          book.unlink(turns);
        }
        sql.run('DELETE FROM memory_removals WHERE id = ?', numberOf(row, 'id'));
      });
    return removed;
  }

  const follow = (turns: readonly string[], words: boolean): void =>
    sql.run(
      'INSERT INTO memory_removals (turns, words, at) VALUES (?, ?, ?)',
      JSON.stringify(turns),
      words ? 1 : 0,
      core.now(),
    );

  /** Returns how many messages went with them. */
  function remove(
    ids: readonly string[],
    how: { words?: boolean; everything?: boolean; call?: ICallContext } = {},
  ): number {
    return core.change((change) => {
      const { words = false, everything = false, call } = how;
      const turns = new Set([...book.turnsOf(ids), ...(everything ? turnsSoFar() : [])]);
      // Who asks for it says once more what is to be forgotten.
      if (call) turns.add(call.turn);
      book.drop(ids);
      const now = core.now();
      sql.run('DELETE FROM memory_deletions WHERE at < ?', now - DELETIONS_KEPT_MS);
      sql.run(
        'INSERT INTO memory_deletions (run, at) VALUES (?, ?) ON CONFLICT (run) DO UPDATE SET at = excluded.at',
        call?.run ?? BY_HAND,
        now,
      );
      follow([...turns], words);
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
