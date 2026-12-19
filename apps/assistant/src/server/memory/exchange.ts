/**
 * Which turns led to a memory. A fact is often told in one turn and kept or deleted in a later one: "shall I
 * remember it?", "yes", or "remember what I said before". Who deletes the memory means those as well, and
 * nothing that was said about something else.
 */
import { sharesTerm } from '@robota-sdk/knowledge-wiki';

import type { IItem } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { IPorts } from '../person/ports';
import type { TBook } from './book';
import en from './locales/en.json';
import ko from './locales/ko.json';

export const EXCHANGE_TABLES = [
  'CREATE TABLE memory_refused (turn TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID',
];

/** How many turns back somebody may mean, and among how many messages they are looked for. */
const TURNS = 5;
const MESSAGES = 60;
const REFUSALS_KEPT_MS = 2 * 86_400_000;

const whole = (words: readonly string[]): string => `(?<!\\p{L})(?:${words.join('|')})(?!\\p{L})`;
/** Words that are in sentences about anything: to like, to have, every day. */
const GENERAL = new RegExp(whole([...ko.general, ...en.general]), 'giu');
const ending = (particles: readonly string[]): RegExp =>
  new RegExp(`(?<=\\p{L})(?:${particles.join('|')})(?!\\p{L})`, 'gu');
const PARTICLE = ending(ko.particles);
/** These may as well be the end of the noun itself, so a text is read both ways. */
const MAYBE_PARTICLE = ending(ko.maybeParticles);
const YES = new RegExp(`^(?:${[...ko.yes, ...en.yes].join('|')})$`, 'iu');

/** What a text is about, without the words that say little and what is attached to the others. */
function subjectOf(text: string): string {
  const about = text.replace(GENERAL, ' ').replace(PARTICLE, '');
  return `${about} ${about.replace(MAYBE_PARTICLE, '')}`;
}
const areAlike = (one: string, other: string): boolean =>
  sharesTerm(subjectOf(one), subjectOf(other));

/** Thumbs up, an OK hand, folded hands, a person who makes a circle, a check mark, a circle, a hundred. */
const YES_SIGN = /[\u{1F44D}\u{1F44C}\u{1F64F}\u{1F646}\u2705\u2B55\u{1F4AF}]/u;

/** A reply that adds nothing to what was asked: "yes", "please do", "what I said before", a thumb. */
function saysLittle(text: string): boolean {
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length > 0 ? words.every((word) => YES.test(word)) : YES_SIGN.test(text);
}

interface ITurnSaid {
  turn: string;
  items: readonly IItem[];
}
const textOf = (items: readonly IItem[]): string => items.map(({ text }) => text).join('\n');
const endsAsking = (items: readonly IItem[]): boolean =>
  /[?\uFF1F]["')\]]*\s*$/u.test(items.findLast(({ who }) => who === 'assistant')?.text ?? '');

export type TExchange = ReturnType<typeof createExchange>;

export function createExchange(core: ICore, ports: IPorts, book: TBook) {
  const { sql } = core;

  /** The turns in which the person spoke before these items, the latest first. */
  function earlierThan(items: readonly IItem[]): ITurnSaid[] {
    const [first] = items;
    const turns = new Set<string>();
    if (!first) return [];
    for (let back = 1; back <= MESSAGES && back < first.pos && turns.size < TURNS; back += 1) {
      const item = ports.thread.item(first.pos - back);
      if (item?.cause === 'said' && item.turn && item.turn !== first.turn) turns.add(item.turn);
    }
    return [...turns].map((turn) => ({ turn, items: ports.thread.ofTurns([turn]) }));
  }

  const wasRefusedIn = ({ turn }: ITurnSaid): boolean =>
    sql.all('SELECT 1 FROM memory_refused WHERE turn = ?', turn).length > 0;

  return {
    /** Something could not be kept in this turn: what is kept in a later one may be the same. */
    refusedIn(turn: string): void {
      const now = core.now();
      sql.run('DELETE FROM memory_refused WHERE at < ?', now - REFUSALS_KEPT_MS);
      sql.run('INSERT OR IGNORE INTO memory_refused (turn, at) VALUES (?, ?)', turn, now);
    },

    /** The turns before this one that led to the memory. Each is looked at on its own. */
    before(memory: string, sentence: string, turn: string): string[] {
      const now = ports.thread.ofTurns([turn]);
      const earlier = earlierThan(now);
      const isAbout = ({ items }: ITurnSaid) => areAlike(sentence, textOf(items));
      const isFree = (said: ITurnSaid) => !book.keptAnother(said.turn, memory);

      const refused = earlier.filter(wasRefusedIn);
      const found = earlier.filter(
        (said) => isAbout(said) && (refused.includes(said) || isFree(said)),
      );
      // Kept now in other words than it was told in: then it is what was refused last.
      const [lastRefused] = refused;
      if (lastRefused && !refused.some(isAbout) && !areAlike(sentence, textOf(now)))
        found.push(lastRefused);
      const [last] = earlier;
      if (last && isFree(last) && endsAsking(last.items) && saysLittle(textOf(now)))
        found.push(last);
      return [...new Set(found.map((said) => said.turn))];
    },
  };
}
