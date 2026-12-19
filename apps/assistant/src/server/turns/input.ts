/** Which words a turn answers, and the request made of them. */
import { codePoints } from '@robota-sdk/service-kit';

import { LIMITS } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { IComposed, IPorts, IWaitingWords } from '../person/ports';
import type { ITurn, TStore } from './store';

/** What one input holds, and the blank line between two messages in it. */
const INPUT_CHARS = 8_000;
const BETWEEN = '\n\n';
/** A turn that could not be answered for this long is given up. */
export const PATIENCE_MS = 12 * 3_600_000;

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

  /**
   * The words the turn has, and those that came since while there is room, each of them whole. A second run
   * takes no new ones: when it brings nothing, the answer to the first ones is shown, and these would be lost.
   */
  function gather({ id: turn, undone }: ITurn): IWaitingWords[] {
    const words = wordsOf(turn);
    if (undone) return words;
    const size = ({ text }: IWaitingWords) => codePoints(text) + BETWEEN.length;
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
      const words = core.change(() => gather(turn));
      const [first] = words;
      const { undone } = turn;
      return (
        first &&
        ports.agent.compose({
          words: words.map(({ text }) => text).join(BETWEEN),
          at: first.at,
          searches,
          // It may speak of a memory that was deleted since.
          ...(undone?.memoryRev === core.revs().memory ? { undone: undone.text } : {}),
        })
      );
    },
  };
}
