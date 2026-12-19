/** What the assistant remembers of the person; all of it can be seen, corrected and deleted. */
import { WikiRefusedError } from '@robota-sdk/knowledge-wiki';
import { bounded } from '@robota-sdk/service-kit';

import {
  LIMITS,
  MEMORY_TOPICS,
  type IMemoryInput,
  type IMemoryView,
  type INamedMemory,
} from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse, type IFeature } from '../person/feature';
import type { IHost, IMemory, IPorts } from '../person/ports';
import { BOOK_TABLES, createBook, isNamed, sentenceOf, type TMemory } from './book';
import { chosen } from './choose';
import { EXCHANGE_TABLES, createExchange } from './exchange';
import { REMOVAL_TABLES, createRemoval } from './removal';
import { createMemoryTools } from './tools';

const named = (memory: TMemory): INamedMemory => ({ id: memory.id, text: sentenceOf(memory) });
const textFrom = (value: unknown): string =>
  bounded(value, LIMITS.memoryChars) ?? refuse('invalid');

function inputFrom(body: Record<string, unknown>): IMemoryInput {
  const about = MEMORY_TOPICS.find((topic) => topic === body['about']) ?? refuse('invalid');
  const text = textFrom(body['text']);
  if (!isNamed(about)) return { text, about };
  return { text, about, name: bounded(body['name'], LIMITS.nameChars) ?? refuse('invalid') };
}

/** A secret is a value the page cannot send: it says what may not be written there. */
function kept<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof WikiRefusedError) refuse('invalid');
    throw error;
  }
}

export function createMemory(core: ICore, ports: IPorts, host: IHost) {
  const book = createBook(core);
  const removal = createRemoval(core, ports, host, book);
  const exchange = createExchange(core, ports, book);

  function views(): IMemoryView[] {
    const all = book.all();
    const said = removal.withWords(all.map(({ id }) => id));
    return all.map((memory) => ({ ...memory, words: said.has(memory.id) }));
  }
  const view = (id: string): IMemoryView => {
    const memory = book.get(id) ?? refuse('not_found');
    return { ...memory, words: removal.withWords([id]).has(id) };
  };

  function correct(old: string, input: IMemoryInput, turn?: string): string {
    const id = book.correct(old, input, turn);
    if (id !== old) ports.thread.refresh('memory', old);
    return id;
  }
  const write = (work: () => string): { memory: IMemoryView } =>
    kept(() =>
      core.change((change) => {
        change.touch('memory');
        return { memory: view(work()) };
      }),
    );

  const port: IMemory = {
    forRun: (words, chars) => chosen(book.all(), words, chars).map(named),
    named(ids) {
      if (ids.length === 0) return [];
      const all = new Map(book.all().map((memory) => [memory.id, memory]));
      return ids.flatMap((id) => all.get(id) ?? []).map(named);
    },
    views,
    names: () => [
      ...new Set(book.all().flatMap(({ about, name }) => (about === 'person' && name) || [])),
    ],
    link(memories, turn, how) {
      core.change(() => {
        const there = memories.map(book.current);
        for (const id of there) if (id !== undefined) book.link(id, turn, how);
        if (there.includes(undefined)) removal.late(turn);
      });
    },
    applyMany({ does, ids }) {
      const done = does === 'remove' ? ids.filter((id) => book.get(id)) : [];
      if (done.length > 0) removal.remove(done);
      return { done, left: ids.filter((id) => !done.includes(id)) };
    },
  };

  const feature = {
    name: 'memory',
    tables: [[...BOOK_TABLES, ...REMOVAL_TABLES, ...EXCHANGE_TABLES]],
    routes: {
      'GET /memories': () => ({ memories: views() }),
      'POST /memories': ({ body }) => write(() => book.add(inputFrom(body))),
      'PUT /memories/:id': ({ params: [id = ''], body }) =>
        write(() => {
          const { about, name } = book.get(id) ?? refuse('not_found');
          const text = textFrom(body['text']);
          const now = correct(id, { text, about, ...(name ? { name } : {}) });
          if (now !== id) removal.correctedByHand();
          return now;
        }),
      'GET /memories/:id/words': ({ params: [id = ''] }) => ({
        items: removal.wordsOf([view(id).id]),
      }),
      'DELETE /memories/:id': ({ params: [id = ''], query }) => ({
        removed: removal.remove([view(id).id], { words: query.words === '1' }),
      }),
      'DELETE /memories': ({ body }) => {
        if (body['confirm'] !== true) refuse('invalid');
        const ids = book.all().map(({ id }) => id);
        removal.remove(ids, { everything: true });
        return { removed: ids.length };
      },
    },
    tools: createMemoryTools({ core, ports, book, removal, exchange, correct }),
    wakeAt: removal.dueAt,
    onWake: () => void removal.finish(),
    export: () => ({ memories: book.all().map(({ id: _id, ...memory }) => memory) }),
  } satisfies IFeature;
  return { port, feature };
}
