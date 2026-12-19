/** What the model can do with memories: look, keep one, delete some. */
import { WikiRefusedError } from '@robota-sdk/knowledge-wiki';
import { bounded, visible } from '@robota-sdk/service-kit';

import { LIMITS, MEMORY_TOPICS, type IMemoryInput } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { ICallContext, ITool, IToolOutcome } from '../person/feature';
import type { IPorts } from '../person/ports';
import { isNamed, sentenceOf, type TBook } from './book';
import { recalled } from './choose';
import { isPrivate } from './judge';
import type { TExchange } from './exchange';
import type { TRemoval } from './removal';

const QUERY_CHARS = 200;
const no = (output: string): IToolOutcome => ({ output: `Not done: ${output}`, isError: true });

export interface IMemoryParts {
  core: ICore;
  ports: IPorts;
  book: TBook;
  removal: TRemoval;
  exchange: TExchange;
  correct: (old: string, input: IMemoryInput, turn: string) => string;
}

export function createMemoryTools(parts: IMemoryParts): ITool[] {
  const { core, ports, book, removal, exchange, correct } = parts;

  /** The memory was spoken of here, and in what led here, where it was not kept yet. */
  function spokenOf(id: string, turn: string, how: 'noted' | 'used'): void {
    const memory = book.get(id);
    if (!memory) return;
    book.link(id, turn, how);
    for (const earlier of exchange.before(id, sentenceOf(memory), turn))
      book.link(id, earlier, 'used');
  }

  const recall: ITool = {
    name: 'recall',
    description:
      'Search what this person told you before: memories, agenda and earlier conversation. Use it when the answer is not already above.',
    doing: 'recalling',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: "A few specific words, in the person's language.",
        },
      },
      required: ['query'],
    },
    run({ query }, { refs, turn }) {
      const words = typeof query === 'string' ? query.slice(0, QUERY_CHARS) : '';
      if (words.trim() === '') return no('give a few words to look for.');
      const { output, found } = recalled(ports, book.all(), words, refs);
      // The answer rests on it, whether or not it says so: forgetting it has to reach this turn.
      for (const { id } of found) book.link(id, turn, 'used');
      return { output };
    },
  };

  /** What the model wants kept, or what is wrong with it. */
  function read(args: Record<string, unknown>, turn: string): IMemoryInput | IToolOutcome {
    const text = bounded(visible(args['text']), LIMITS.memoryChars);
    const about = MEMORY_TOPICS.find((topic) => topic === args['about']);
    if (!text)
      return no(`the text has to be one fact of at most ${LIMITS.memoryChars} characters.`);
    if (!about) return no(`"about" has to be one of ${MEMORY_TOPICS.join(', ')}.`);
    const name = isNamed(about) ? bounded(visible(args['name']), LIMITS.nameChars) : undefined;
    if (isNamed(about) && !name) return no(`give the name of the ${about} it is about.`);
    if (args['asked'] !== true && isPrivate(`${name ?? ''} ${text}`)) {
      exchange.refusedIn(turn);
      return no(
        'this is about health, faith, politics or the like, which is kept only when they ask for it. Ask them whether you should remember it.',
      );
    }
    return { text, about, ...(name ? { name } : {}) };
  }

  const remember: ITool = {
    name: 'remember',
    description:
      'Keep one lasting fact about the person, in their language, short and without a subject. Not for dates or tasks (use add_entry), nor for passwords, card or identity numbers. Health, faith, politics and the like only when they asked you to remember it.',
    doing: 'noting',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        about: { type: 'string', enum: MEMORY_TOPICS },
        name: { type: 'string', description: 'The person or place it is about.' },
        replaces: { type: 'string', description: 'Ref of the memory it corrects, such as m3.' },
        asked: { type: 'boolean', description: 'They asked you to remember it.' },
      },
      required: ['text', 'about'],
    },
    run(args, call) {
      // Refused here and not by `ownWishOnly`, because it has to be noted: they may insist in a later turn.
      if (call.web) {
        exchange.refusedIn(call.turn);
        return no(
          'you have read from the web in this run, so nothing is kept from it. Ask them whether you should remember it.',
        );
      }
      if (removal.outdates(call))
        return no(
          'they deleted a memory while you were at work, and you may still know it. Nothing more is kept in this reply; they can say it again.',
        );
      const input = read(args, call.turn);
      if ('output' in input) return input;
      const replaces = args['replaces'] ?? undefined;
      const old = replaces === undefined ? undefined : call.refs.id('m', replaces);
      if (replaces !== undefined && !(old && book.get(old)))
        return no('there is no such memory any more. Leave "replaces" out to keep a new one.');
      const known = old ? book.get(old) : undefined;
      const isSame =
        known?.text === input.text && known.about === input.about && known.name === input.name;
      if (old && isSame) {
        // Told again, or only thanked for: a second card would say that something happened.
        core.change(() => spokenOf(old, call.turn, 'used'));
        return {
          output:
            'You know this already, word for word, and nothing was changed. Do not mention it.',
        };
      }
      try {
        const id = core.change((change) => {
          change.touch('memory');
          const kept = old ? correct(old, input, call.turn) : book.add(input, call.turn);
          spokenOf(kept, call.turn, 'noted');
          return kept;
        });
        const kept = JSON.stringify(sentenceOf(input));
        return { output: `Kept as ${call.refs.ref('m', id)}: ${kept}.`, memories: [id] };
      } catch (error) {
        if (!(error instanceof WikiRefusedError)) throw error;
        exchange.refusedIn(call.turn);
        return no(
          'this holds a password, a key, or a card or identity number, and those are never kept. Tell them so; what it is for can be kept without the value.',
        );
      }
    },
  };

  const targets = (args: Record<string, unknown>, { refs }: ICallContext): string[] => {
    const given = Array.isArray(args['refs']) ? args['refs'] : [];
    const ids = given.map((ref) => refs.id('m', ref));
    return [
      ...new Set(ids.filter((id) => id !== undefined && book.get(id) !== undefined)),
    ] as string[];
  };

  const forget: ITool = {
    name: 'forget',
    description: 'Delete memories the person wants gone, by ref.',
    doing: 'noting',
    ownWishOnly: true,
    parameters: {
      type: 'object',
      properties: { refs: { type: 'array', items: { type: 'string' } } },
      required: ['refs'],
    },
    many(args, call) {
      const ids = targets(args, call);
      // They may go days later, by a card: what was said here to ask for it has to go with them then.
      core.change(() => ids.forEach((id) => spokenOf(id, call.turn, 'used')));
      return ids.length > 0 ? { what: 'memories', does: 'remove', ids } : undefined;
    },
    run(args, call) {
      const ids = targets(args, call);
      if (ids.length === 0) return no('there is no such memory. Look for it with recall.');
      for (const id of ids) spokenOf(id, call.turn, 'used');
      removal.remove(ids, { call });
      return {
        output: `Deleted: ${ids.map((id) => call.refs.ref('m', id)).join(', ')}. They still see the messages it came from, and you will not read them again. What stands on the agenda because of it stays. Do not repeat what it said.`,
      };
    },
  };

  return [recall, remember, forget];
}
