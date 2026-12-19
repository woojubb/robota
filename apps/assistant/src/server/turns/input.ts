/** Which words a turn answers, and the request made of them. */
import { codePoints } from '@robota-sdk/service-kit';

import { LIMITS } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { IComposed, IPorts, IWaitingWords } from '../person/ports';
import { zonedParts } from '../time/zone';
import type { ITurn, TStore } from './store';

/** What one input holds, and what stands around each message in it: a blank line, and the time when it is old. */
const INPUT_CHARS = 8_000;
const AROUND_CHARS = 2 + '[2026-12-19 09:41] '.length;
/** From then on a run is told when the words were written: they may say "in an hour". */
const OLD_MS = 10 * 60_000;
/** A turn that could not be answered for this long is given up. */
const PATIENCE_MS = 12 * 3_600_000;

export type TInput = ReturnType<typeof createInput>;

export function createInput(core: ICore, ports: IPorts, store: TStore) {
  /** Opens a turn when words wait and none is open. Inside a change. */
  function begin(): void {
    if (store.open('asked') || ports.thread.waiting().length === 0) return;
    open();
  }

  function open(): string {
    const id = core.newId();
    const now = core.now();
    store.insert({
      id,
      lane: 'asked',
      run: core.newId(),
      tryAt: now,
      giveUpAt: now + PATIENCE_MS,
    });
    return id;
  }

  const wordsOf = (turn: string): IWaitingWords[] =>
    ports.thread
      .ofTurns([turn])
      .filter(({ who }) => who === 'person')
      .map(({ pos, text, at }) => ({ pos, text, at: Date.parse(at) }));

  /** The words the turn has, and those that came since while there is room, each of them whole. */
  function gather(turn: string): IWaitingWords[] {
    const words = wordsOf(turn);
    const size = ({ text }: IWaitingWords) => codePoints(text) + AROUND_CHARS;
    let room = INPUT_CHARS - words.reduce((sum, one) => sum + size(one), 0);
    const more: IWaitingWords[] = [];
    for (const one of ports.thread.waiting()) {
      room -= size(one);
      if (room < 0) break;
      more.push(one);
    }
    if (more.length > 0)
      ports.thread.take(
        more.map(({ pos }) => pos),
        turn,
      );
    return [...words, ...more];
  }

  function asInput(words: readonly IWaitingWords[]): string {
    const now = core.now();
    const zone = ports.profile.zone();
    return words
      .map(({ text, at }) => {
        if (now - at < OLD_MS) return text;
        const { date, time } = zonedParts(at, zone);
        return `[${date} ${time}] ${text}`;
      })
      .join('\n\n');
  }

  return {
    begin,
    open,
    wordsOf,

    /** The request for a turn as things are now; `undefined` when nothing is left to answer. */
    compose(turn: ITurn, atMost = Number.POSITIVE_INFINITY): IComposed | undefined {
      const left =
        LIMITS.searchesPerDay - core.today('searches') - store.searchesHeldBeside(turn.lane);
      const searches = Math.max(0, Math.min(left, atMost));
      if (turn.work)
        return ports.agent.compose({ words: turn.work.title, own: turn.work, searches });
      const words = core.change(() => gather(turn.id));
      return words.length > 0
        ? ports.agent.compose({ words: asInput(words), searches })
        : undefined;
    },
  };
}
