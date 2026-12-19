/** Which memories a run is told, and what a search of everything known finds. */
import { probes, rankByPairs } from '@robota-sdk/knowledge-wiki';
import { zonedParts } from '@robota-sdk/service-kit';

import { LIMITS, type IEntryView } from '../../shared/contract';
import type { IRefs } from '../person/feature';
import type { IHistoryEntry, IPorts } from '../person/ports';
import { sentenceOf, type TMemory } from './book';

const ranked = (memories: readonly TMemory[], words: string) =>
  rankByPairs(
    memories.map((memory) => ({ memory, title: memory.name ?? '', text: memory.text })),
    words,
  ).map(({ thing, score }) => ({ memory: thing.memory, score }));
const nearest = (memories: readonly TMemory[], words: string): TMemory[] =>
  ranked(memories, words).map(({ memory }) => memory);

/**
 * All of them while they fit. Otherwise the person and their routines first, which leave a third for what is
 * nearest to the words about anything else.
 */
export function chosen(all: readonly TMemory[], words: string, chars: number): TMemory[] {
  let room = chars;
  const taken = new Set<TMemory>();
  const take = (memories: readonly TMemory[], leave = 0) => {
    for (const memory of memories) {
      const { length } = sentenceOf(memory);
      if (taken.has(memory) || room - length < leave) continue;
      taken.add(memory);
      room -= length;
    }
  };
  if (all.reduce((sum, memory) => sum + sentenceOf(memory).length, 0) <= chars) return [...all];
  const isOwn = ({ about }: TMemory) => about === 'me' || about === 'routine';
  const own = all.filter(isOwn);
  const ownFirst = [...nearest(own, words), ...own.toReversed()];
  take(ownFirst, chars / 3);
  take(
    nearest(
      all.filter((memory) => !isOwn(memory)),
      words,
    ),
  );
  take(ownFirst);
  return all.filter((memory) => taken.has(memory));
}

const RECALL_CHARS = 4_000;
const MEMORIES_CHARS = 1_400;
const ENTRIES_CHARS = 900;
/** Each part is looked for on its own, so that a rare one is found however many hold a common one. */
const PARTS = 16;
const MESSAGES_FOR_PART = 40;
const RANKED_CHARS = 4_000;
const SHOWN_CHARS = 300;
/** What comes this near to the best is what was looked for; the rest only shares a word with it. */
const CLEARLY = 0.5;

/** The part of a message around what was looked for. */
function excerpt(text: string, sought: readonly string[]): string {
  if (text.length <= SHOWN_CHARS) return text;
  const plain = text.toLowerCase();
  const first = Math.min(...sought.map((part) => plain.indexOf(part)).filter((at) => at >= 0));
  const from = Number.isFinite(first) ? Math.max(0, first - SHOWN_CHARS / 3) : 0;
  const part = text.slice(from, from + SHOWN_CHARS);
  return `${from > 0 ? '…' : ''}${part}${from + SHOWN_CHARS < text.length ? '…' : ''}`;
}

/** Lines under a heading, as many as fit; nothing at all when there is none. */
function section(heading: string, lines: readonly string[], chars: number): string {
  let text = '';
  for (const line of lines)
    if (heading.length + text.length + line.length + 2 <= chars) text += `\n${line}`;
  return text && `${heading}${text}\n`;
}

function entryLine(entry: IEntryView, refs: IRefs): string {
  const when = [entry.date, entry.time].filter(Boolean).join(' ') || 'no date';
  const repeat = entry.repeat ? `, every ${entry.repeat.every}` : '';
  return `${refs.ref('e', entry.id)}: ${JSON.stringify(entry.title)}, ${when}${repeat}`;
}

export function recalled(
  ports: IPorts,
  memories: readonly TMemory[],
  query: string,
  refs: IRefs,
): { output: string; found: TMemory[] } {
  const near = ranked(memories, query);
  const best = near[0]?.score ?? 0;
  const sought = probes(query).slice(0, PARTS);
  const entries = rankByPairs(
    ports.agenda.open(LIMITS.entries).map((entry) => ({ entry, title: '', text: entry.title })),
    query,
  );
  const said = new Map<number, IHistoryEntry>();
  for (const part of sought)
    for (const message of ports.thread.find([part], MESSAGES_FOR_PART))
      said.set(message.pos, message);
  const messages = rankByPairs(
    [...said.values()].map((message) => ({
      message,
      title: '',
      text: message.text.slice(0, RANKED_CHARS),
    })),
    query,
  );
  const zone = ports.profile.zone();
  const known =
    section(
      'What you remember:',
      near.map(
        ({ memory }) => `${refs.ref('m', memory.id)}: ${JSON.stringify(sentenceOf(memory))}`,
      ),
      MEMORIES_CHARS,
    ) +
    section(
      'On the agenda:',
      entries.map(({ thing }) => entryLine(thing.entry, refs)),
      ENTRIES_CHARS,
    );
  const earlier = section(
    'Said earlier, the nearest first:',
    messages.map(({ thing: { message } }) => {
      const { date, time } = zonedParts(message.at, zone);
      const who = message.role === 'user' ? 'They' : 'You';
      return `${date} ${time} ${who}: ${JSON.stringify(excerpt(message.text, sought))}`;
    }),
    RECALL_CHARS - known.length,
  );
  return {
    output: known + earlier || 'Nothing was found. Say so, and do not guess.',
    found: near.filter(({ score }) => score >= best * CLEARLY).map(({ memory }) => memory),
  };
}
