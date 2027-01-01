/** The conversation: one thread without an end, in the order things were said. */
import { cut, numberOf, textOf, type TRow } from '@robota-sdk/service-kit';

import { LIMITS, type IChanges, type IItem } from '../../shared/contract';
import { readingBirthInput, READING_CONTEXT_MS } from '../../shared/requested-site';
import { excerpt, foldAscii, searchPhrase } from '../../shared/thread-search';
import { guidedReading } from '../agent/reading';
import type { ICore } from '../person/core';
import { refuse, type IFeature } from '../person/feature';
import type { IHost, IPorts, IThread } from '../person/ports';
import { messagesLeft } from '../turns/amounts';
import { THREAD_TABLES, extraOf, itemOf, mentions, saidOf, type IExtra } from './rows';

const DAY_MS = 86_400_000;
/** A page that comes back within this time still learns what was removed. */
const GONE_KEPT_MS = 30 * DAY_MS;
const PAGE_ITEMS = 50;
/** More than this at once is given in parts: the page asks again from the number it got. */
const CHANGED_ITEMS = 200;
const LONGEST_WAIT_S = 25;
/** Between one wait of a page and its next. */
const BETWEEN_WAITS_MS = 5_000;
const FIND_WORDS = 20;

/** The many as one parameter: the database takes only so many of them. */
const AMONG = 'IN (SELECT value FROM json_each(?))';

const whole = (value: unknown): number =>
  typeof value === 'string' && /^\d{1,15}$/u.test(value) ? Number(value) : refuse('invalid');

export function createThread(core: ICore, ports: IPorts, _host: IHost) {
  const { sql } = core;
  const items = (rows: readonly TRow[]): IItem[] =>
    rows.map((row) => itemOf(row, ports)).sort((one, other) => one.pos - other.pos);

  function index(pos: number, extra: IExtra): void {
    sql.run('DELETE FROM cards WHERE pos = ?', pos);
    for (const { kind, ref } of mentions(extra))
      sql.run('INSERT OR IGNORE INTO cards (kind, ref, pos) VALUES (?, ?, ?)', kind, ref, pos);
  }

  /** The turn whose words are being answered: they are the question and not what was said before. */
  function answering(): string {
    const turn = ports.turns.view();
    return turn && turn.state !== 'failed' ? turn.id : '';
  }

  /** What a run or a search may read, without the words that still want their answer. */
  const READABLE = `who != 'gone' AND hushed = 0 AND text != ''
    AND NOT (who = 'person' AND (turn IS NULL OR turn = ?))`;
  // An earlier answer to a standalone birth date may itself repeat the date.
  const FOR_AGENT = `${READABLE} AND NOT EXISTS (
    SELECT 1 FROM thread AS supplied WHERE supplied.turn = thread.turn
    AND supplied.who = 'person' AND json_extract(supplied.extra, '$.readingDate') = 1)`;
  // A single message from a combined request cannot establish the subject for a new card.
  const FOR_READING = `${READABLE} AND pos >= ? AND pos < ? AND NOT EXISTS (
    SELECT 1 FROM thread AS other WHERE thread.who = 'person' AND other.turn = thread.turn
    AND other.who = 'person' AND other.pos != thread.pos)`;

  const port: IThread = {
    add(item) {
      const id = item.id ?? core.newId();
      const known = sql.all('SELECT pos FROM thread WHERE id = ?', id)[0];
      if (known) return numberOf(known, 'pos');
      const { used, noted, sources, cards, cut: short, notOnAgenda, unchanged } = item;
      const extra: IExtra = {
        ...(used?.length ? { used } : {}),
        ...(noted?.length ? { noted } : {}),
        ...(sources?.length ? { sources } : {}),
        ...(cards?.length ? { cards } : {}),
        ...(short ? { cut: short } : {}),
        ...(notOnAgenda ? { notOnAgenda } : {}),
        ...(unchanged ? { unchanged } : {}),
      };
      const turn = item.turn ?? null;
      return core.change(({ rev }) => {
        const [row = {}] = sql.all(
          `INSERT INTO thread (id, rev, who, cause, text, extra, turn, at, hushed)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, EXISTS (SELECT 1 FROM hushed WHERE turn = ?))
           RETURNING pos`,
          id,
          rev,
          item.who,
          item.cause,
          item.text,
          JSON.stringify(extra),
          turn,
          item.at ?? core.now(),
          turn,
        );
        const pos = numberOf(row, 'pos');
        index(pos, extra);
        if (item.deliver) ports.delivery.announce(pos, item.deliver.urgency, item.deliver.at);
        return pos;
      });
    },

    amend(pos, change) {
      const row = sql.all("SELECT extra FROM thread WHERE pos = ? AND who != 'gone'", pos)[0];
      if (!row) return;
      const current = extraOf(row);
      if (change.readingDate && current.readingDate && Object.keys(change).length === 1) return;
      const extra = { ...current, ...change };
      core.change(({ rev }) => {
        sql.run(
          'UPDATE thread SET extra = ?, rev = ? WHERE pos = ?',
          JSON.stringify(extra),
          rev,
          pos,
        );
        index(pos, extra);
      });
    },

    item: (pos) => items(sql.all("SELECT * FROM thread WHERE pos = ? AND who != 'gone'", pos))[0],

    readingBirthAt(pos, id) {
      const now = core.now();
      const since = now - READING_CONTEXT_MS;
      const [card] = sql.all(
        `SELECT card.extra, question.pos, question.text, question.at, question.who, question.cause
          FROM thread AS card
          JOIN thread AS question ON question.turn = card.turn
          WHERE card.pos = ? AND card.id = ? AND card.who = 'assistant'
          AND card.cause = 'answer' AND card.hushed = 0 AND card.at > ? AND card.at <= ?
          AND question.who = 'person' AND question.cause = 'said'
          AND question.hushed = 0 AND question.pos < card.pos`,
        pos,
        id,
        since,
        now,
      );
      if (!card) return;
      const ref = extraOf(card).cards?.find((one) => one.kind === 'reading');
      if (!ref?.datePos || ref.datePos >= pos) return;
      // A newer question, even one later withdrawn, invalidates this offer.
      const [source] = sql.all(
        `SELECT text, extra FROM thread WHERE pos = ? AND who = 'person' AND cause = 'said'
          AND hushed = 0 AND at > ? AND at <= ?
          AND NOT EXISTS (SELECT 1 FROM thread WHERE pos > ?
            AND (hushed = 1 OR who = 'gone' OR (who = 'person' AND pos > ?)))`,
        ref.datePos,
        since,
        now,
        ref.datePos,
        pos,
      );
      if (!source || !extraOf(source).readingDate) return;
      // The original request may have expired or been withdrawn before the date itself.
      const current = guidedReading(saidOf(card), port, now);
      if (current?.datePos !== ref.datePos || current.focus !== ref.focus) return;
      return readingBirthInput(textOf(source, 'text')) ?? undefined;
    },

    remove(positions) {
      const which = JSON.stringify(positions);
      return core.change(({ rev }) => {
        const now = core.now();
        const actions = sql.all(
          `SELECT DISTINCT ref FROM cards WHERE kind = 'action' AND pos ${AMONG}`,
          which,
        );
        const approvals = sql.all(
          `SELECT DISTINCT ref FROM cards WHERE kind = 'mcp' AND pos ${AMONG}`,
          which,
        );
        const removed = sql.all(
          `UPDATE thread SET who = 'gone', text = '', extra = '{}', turn = NULL, rev = ?, gone_at = ?
           WHERE who != 'gone' AND pos ${AMONG} RETURNING pos`,
          rev,
          now,
          which,
        );
        sql.run(`DELETE FROM cards WHERE pos ${AMONG}`, which);
        sql.run('DELETE FROM thread WHERE gone_at < ?', now - GONE_KEPT_MS);
        if (actions.length > 0) ports.actions.forget(actions.map((row) => textOf(row, 'ref')));
        if (approvals.length > 0)
          ports.mcpApprovals.forget(approvals.map((row) => textOf(row, 'ref')));
        if (removed.length > 0) ports.previews.prune();
        return removed.length;
      });
    },

    hush(turns) {
      core.change(() => {
        if (turns === 'all') {
          sql.run('UPDATE thread SET hushed = 1');
          // Also those that are answered now, or whose result waits for its time.
          sql.run('INSERT OR IGNORE INTO hushed (turn) SELECT id FROM turns');
          return;
        }
        const which = JSON.stringify(turns);
        sql.run(`UPDATE thread SET hushed = 1 WHERE turn ${AMONG}`, which);
        sql.run('INSERT OR IGNORE INTO hushed (turn) SELECT value FROM json_each(?)', which);
      });
    },

    ofTurns: (turns) =>
      items(
        sql.all(`SELECT * FROM thread WHERE turn ${AMONG} ORDER BY pos`, JSON.stringify(turns)),
      ),

    refresh(kind, id) {
      core.change(({ rev }) =>
        sql.run(
          'UPDATE thread SET rev = ? WHERE pos IN (SELECT pos FROM cards WHERE kind = ? AND ref = ?)',
          rev,
          kind,
          id,
        ),
      );
    },

    waiting: () =>
      sql
        .all("SELECT pos, text, at FROM thread WHERE who = 'person' AND turn IS NULL ORDER BY pos")
        .map((row) => ({
          pos: numberOf(row, 'pos'),
          text: textOf(row, 'text'),
          at: numberOf(row, 'at'),
        })),

    take(positions, turn) {
      const which = JSON.stringify(positions);
      core.change(({ rev }) => {
        sql.run(
          `UPDATE thread SET turn = ?, rev = ? WHERE who = 'person' AND pos ${AMONG}`,
          turn,
          rev,
          which,
        );
        // What answers words that nobody may read again is not read again either.
        sql.run(
          `INSERT OR IGNORE INTO hushed (turn)
           SELECT ? WHERE EXISTS (SELECT 1 FROM thread WHERE hushed = 1 AND pos ${AMONG})`,
          turn,
          which,
        );
      });
    },

    history({ entries, chars, eachChars, readingBefore }) {
      const rows = sql.all(
        `SELECT * FROM thread WHERE ${readingBefore === undefined ? FOR_AGENT : FOR_READING}
         ORDER BY pos DESC LIMIT ?`,
        answering(),
        ...(readingBefore === undefined ? [] : [readingBefore - entries, readingBefore]),
        entries,
      );
      const kept = [];
      let room = chars;
      for (const row of rows) {
        const { pos, ...said } = saidOf(row);
        // A missing position may have held a change of mind.
        if (readingBefore !== undefined && pos !== readingBefore - kept.length - 1) break;
        // Keep every position for gap detection, but only human words establish a reading.
        const short =
          readingBefore !== undefined && said.role === 'assistant' ? '' : cut(said.text, eachChars);
        room -= short.length;
        if (room < 0) break;
        kept.unshift({ ...said, text: short, ...(readingBefore === undefined ? {} : { pos }) });
      }
      return kept;
    },

    find(words, limit, forWhom) {
      const sought = words.slice(0, FIND_WORDS).map(foldAscii);
      if (sought.length === 0) return [];
      return sql
        .all(
          `SELECT * FROM thread WHERE ${forWhom === 'person' ? READABLE : FOR_AGENT}
           AND (${sought.map(() => 'instr(lower(text), ?) > 0').join(' OR ')})
           ORDER BY pos DESC LIMIT ?`,
          answering(),
          ...sought,
          limit,
        )
        .map(saidOf);
    },
  };

  /** Everything that changed after a number, removals included, and the number up to which that is so. */
  function changedAfter(after: number): { rev: number; items: IItem[] } {
    const rows = sql.all(
      'SELECT * FROM thread WHERE rev > ? ORDER BY rev LIMIT ?',
      after,
      CHANGED_ITEMS + 1,
    );
    const beyond = rows[CHANGED_ITEMS];
    if (!beyond) return { rev: core.revs().rev, items: items(rows) };
    // Never in the middle of one change: the rest of it would not be newer than the number given.
    const next = numberOf(beyond, 'rev');
    const before = rows.filter((row) => numberOf(row, 'rev') < next);
    if (before.length > 0) return { rev: numberOf(before.at(-1)!, 'rev'), items: items(before) };
    return { rev: next, items: items(sql.all('SELECT * FROM thread WHERE rev = ?', next)) };
  }

  function changes(after: number): IChanges {
    const { agenda, memory, profile } = core.revs();
    const turn = ports.turns.view();
    const next = ports.agenda.next();
    return {
      ...changedAfter(after),
      ...(turn ? { turn } : {}),
      ...ports.previews.view(),
      ...(next ? { next } : {}),
      messagesLeft: messagesLeft(core),
      lists: { agenda, memory, profile },
    };
  }

  /** The items before a position, the oldest first. */
  function page(before: number): { items: IItem[]; more: boolean } {
    const rows = sql.all(
      "SELECT * FROM thread WHERE pos < ? AND who != 'gone' ORDER BY pos DESC LIMIT ?",
      before,
      PAGE_ITEMS + 1,
    );
    return { items: items(rows.slice(0, PAGE_ITEMS)), more: rows.length > PAGE_ITEMS };
  }

  const feature = {
    name: 'thread',
    tables: THREAD_TABLES,
    routes: {
      'GET /changes': async ({ query, session }) => {
        const after = whole(query.after);
        const waitMs = Math.min(whole(query.wait), LONGEST_WAIT_S) * 1_000;
        const now = core.now();
        ports.profile.visited();
        ports.delivery.looking(
          session,
          query.looking === '1' ? now + waitMs + BETWEEN_WAITS_MS : now,
        );
        await core.newer(after, waitMs);
        return changes(after);
      },
      'GET /thread': ({ query }) =>
        page(query.before === undefined ? Number.MAX_SAFE_INTEGER : whole(query.before)),
      'POST /thread/search': ({ body }) => {
        const phrase = searchPhrase(body['text']) || refuse('invalid');
        return {
          matches: port.find([phrase], LIMITS.threadMatches, 'person').map(({ pos, role, text, at }) => ({
            pos, who: role === 'user' ? 'person' : 'assistant',
            text: excerpt(text, phrase), at: new Date(at).toISOString(),
          })),
        };
      },
    },
    export: () => ({
      conversation: sql.all("SELECT * FROM thread WHERE who != 'gone' ORDER BY pos").map((row) => ({
        who: textOf(row, 'who'),
        text: textOf(row, 'text'),
        at: new Date(numberOf(row, 'at')).toISOString(),
        sources: extraOf(row).sources,
      })),
    }),
  } satisfies IFeature;
  return { port, feature };
}
