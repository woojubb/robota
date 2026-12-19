/**
 * Which turns a memory was said in. A fact is often told in one turn and confirmed in the next: "shall I
 * remember it?", "yes". Who deletes it later means the first as well.
 */
import { sharesTerm } from '@robota-sdk/knowledge-wiki';

import type { IItem } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { IPorts } from '../person/ports';

export const EXCHANGE_TABLES = [
  'CREATE TABLE memory_refused (turn TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID',
];

/** How far back an exchange may reach, and how many messages may stand between two turns of it. */
const TURNS = 3;
const MESSAGES_BETWEEN = 30;
const REFUSALS_KEPT_MS = 2 * 86_400_000;

const textOfAll = (items: readonly IItem[]): string => items.map(({ text }) => text).join('\n');
const endsAsking = (items: readonly IItem[]): boolean =>
  /[?\uFF1F]["')\]]*\s*$/u.test(items.findLast(({ who }) => who === 'assistant')?.text ?? '');

export type TExchange = ReturnType<typeof createExchange>;

export function createExchange(core: ICore, ports: IPorts) {
  const { sql } = core;

  /** The turn in which the person spoke last before these items. */
  function before(items: readonly IItem[]): string | undefined {
    const first = items[0];
    if (!first) return undefined;
    for (let pos = first.pos - 1; pos > 0 && pos >= first.pos - MESSAGES_BETWEEN; pos -= 1) {
      const item = ports.thread.item(pos);
      if (item?.cause === 'said' && item.turn && item.turn !== first.turn) return item.turn;
    }
    return undefined;
  }

  const wasRefusedIn = (turn: string): boolean =>
    sql.all('SELECT 1 FROM memory_refused WHERE turn = ?', turn).length > 0;

  return {
    /** Something could not be kept in this turn: what is kept in the next may be the same. */
    refusedIn(turn: string): void {
      const now = core.now();
      sql.run('DELETE FROM memory_refused WHERE at < ?', now - REFUSALS_KEPT_MS);
      sql.run('INSERT OR IGNORE INTO memory_refused (turn, at) VALUES (?, ?)', turn, now);
    },

    /** This turn and those right before it that speak of the same, or that it only says yes to. */
    turnsOf(sentence: string, turn: string): string[] {
      const turns = [turn];
      let items = ports.thread.ofTurns([turn]);
      while (turns.length <= TURNS) {
        const earlier = before(items);
        if (earlier === undefined) break;
        const said = ports.thread.ofTurns([earlier]);
        const isSame =
          wasRefusedIn(earlier) ||
          sharesTerm(sentence, textOfAll(said)) ||
          (endsAsking(said) && !sharesTerm(sentence, textOfAll(items)));
        if (!isSame) break;
        turns.push(earlier);
        items = said;
      }
      return turns;
    },
  };
}
