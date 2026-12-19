/** How a turn ends, each time in one step: its answer, a failure the person learns of, or a stop. */
import { cut, type IPlatformRun } from '@robota-sdk/service-kit';

import type { TErrorCode } from '../../shared/contract';
import { voiceFor } from '../messages/thread';
import type { ICore } from '../person/core';
import type { INewItem, IPorts, TCardRef } from '../person/ports';
import { isUsedUp } from './amounts';
import type { TDrops } from './drops';
import type { TInput } from './input';
import { pauseAfter } from './outside';
import {
  addressesIn,
  answerOf,
  failureOf,
  foundBy,
  readsWeb,
  sourcesOf,
  useOf,
  wasLeftAlone,
} from './run';
import type { IMade, ISaid, ITurn, TStore } from './store';

const ANSWER_CHARS = 20_000;

export type TEnds = ReturnType<typeof createEnds>;

/** What is said when something was changed and nothing of it can be shown, such as a way of speaking. */
const UNSEEN = { saved: 'changed', stopped: 'stoppedUnseen', done: 'doneUnseen' } as const;

export function createEnds(
  core: ICore,
  ports: IPorts,
  store: TStore,
  drops: TDrops,
  input: TInput,
) {
  const own = () => voiceFor(ports.profile.get());
  /** While all there is are cards nothing was done yet, and the words must not say that it was. */
  function ownOf({ entries, memories, actions }: IMade, how: keyof typeof UNSEEN): string {
    if (entries.length + memories.length > 0) return own()[how];
    return own()[actions.length > 0 ? 'waiting' : UNSEEN[how]];
  }

  /** Every end is one step of the database, and none when somebody else ended the turn meanwhile. */
  function end(turn: ITurn, how: () => void): void {
    core.change(() => {
      if (!store.still(turn)) return;
      how();
      if (turn.lane === 'asked') input.begin();
    });
  }

  /**
   * Puts a message of the assistant down. It is always handed to who reaches the person: a page that was
   * looking a moment ago may have been closed since.
   */
  function say(turn: ITurn, item: Pick<INewItem, 'cause' | 'text'> & Partial<INewItem>): void {
    ports.thread.add({ who: 'assistant', turn: turn.id, deliver: { urgency: 'own' }, ...item });
  }

  /** An answer in which what the turn made or changed can be seen. */
  function answer(
    turn: ITurn,
    made: IMade,
    item: Pick<INewItem, 'text'> & Partial<INewItem>,
  ): void {
    const cards: TCardRef[] = [
      ...made.entries.map((id) => ({ kind: 'entry' as const, id })),
      ...made.actions.map((id) => ({ kind: 'action' as const, id })),
    ];
    say(turn, { cause: 'answer', noted: made.memories, cards, ...item });
    if (item.used?.length) ports.memory.link(item.used, turn.id, 'used');
    if (made.memories.length > 0) ports.memory.link(made.memories, turn.id, 'noted');
  }

  /** The answer of a run as it was given, marked when it promises what the agenda does not hold. */
  function tell(turn: ITurn, made: IMade, { text, used, sources, cut: short }: ISaid): void {
    answer(turn, made, {
      text: text || ownOf(made, 'done'),
      used,
      sources,
      ...(short ? { cut: short } : {}),
      ...(made.entries.length === 0 && ports.agent.promises(text) ? { notOnAgenda: true } : {}),
    });
    store.end(turn, 'done', core.now());
  }

  /**
   * What was saved stays and is shown, and nothing offers to do it a second time. Otherwise the words keep
   * their place and can be asked again, and the conversation says so. A first answer that promised something
   * is shown after all: marked, the person can put it on the agenda themselves. One that said it was done is
   * not true and stays unsaid.
   */
  function fail(turn: ITurn, reason: TErrorCode): void {
    if (turn.work) {
      store.end(turn, 'failed', core.now(), reason);
      ports.own.ended(turn.work, { failed: reason });
      return;
    }
    const made = store.made(turn.run);
    if (made.changed) {
      answer(turn, made, { text: ownOf(made, 'saved') });
      store.end(turn, 'done', core.now());
      return;
    }
    if (turn.undone && ports.agent.promises(turn.undone.text)) return tell(turn, made, turn.undone);
    store.end(turn, 'failed', core.now(), reason);
    say(turn, { cause: 'notice', text: own().failed });
  }

  /** The only addresses an answer may lead to; whatever it likes when nobody outside had a say in it. */
  function known(turn: ITurn, run: IPlatformRun): string[] | undefined {
    if (!readsWeb(run)) return undefined;
    const theirs = turn.work ? [turn.work.title] : input.wordsOf(turn.id).map(({ text }) => text);
    return [...foundBy(run).map(({ url }) => url), ...theirs.flatMap(addressesIn)];
  }

  /** The same words go to a second run at once, which is told what the first one only said. */
  function onceMore(turn: ITurn, said: ISaid): void {
    const undone = { ...said, memoryRev: core.revs().memory };
    if (isUsedUp(core)) return fail({ ...turn, undone }, 'person_daily_limit');
    store.forgetCalls(turn.run);
    store.set(turn.id, {
      state: 'new',
      run: core.newId(),
      request: null,
      undone: JSON.stringify(undone),
      doing: null,
      query: null,
      reason: null,
      tries: 0,
      try_at: core.now(),
    });
  }

  function succeed(turn: ITurn, run: IPlatformRun): void {
    const refs = ports.agent.refs(turn.refs);
    const { text, used } = ports.agent.read(answerOf(run), refs, known(turn, run));
    const shown = cut(text, ANSWER_CHARS);
    const sources = sourcesOf(run);
    if (turn.work) {
      if (shown === '') return fail(turn, 'unavailable');
      store.end(turn, 'done', core.now());
      return ports.own.ended(turn.work, {
        text: shown,
        turn: turn.id,
        ...(used.length > 0 ? { used } : {}),
        ...(sources.length > 0 ? { sources } : {}),
      });
    }
    const made = store.made(turn.run);
    if (shown === '' && !made.changed) return fail(turn, 'unavailable');
    const isCut = run.result?.cut === true || shown.length < text.length;
    const said: ISaid = { text: shown, used, sources, ...(isCut ? { cut: true } : {}) };
    if (!made.changed && !turn.undone && ports.agent.claims(shown)) return onceMore(turn, said);
    tell(turn, made, said);
  }

  /** The same words again, after a little while, as a run of its own. Nothing was made or changed yet. */
  function renew(turn: ITurn): void {
    store.forgetCalls(turn.run);
    store.set(turn.id, {
      state: 'new',
      run: core.newId(),
      request: null,
      doing: null,
      query: null,
      reason: 'unavailable',
      tries: turn.tries + 1,
      try_at: Math.min(core.now() + pauseAfter(turn.tries), turn.giveUpAt),
    });
  }

  return {
    /** The run is over. `false`: the turn is not, and waits a little. */
    over(turn: ITurn, run: IPlatformRun): boolean {
      const again = wasLeftAlone(run) && !store.made(turn.run).changed;
      end(turn, () => {
        drops.finished(turn.run, useOf(run));
        if (run.status === 'succeeded') succeed(turn, run);
        else if (again) renew(turn);
        else fail(turn, failureOf(run));
      });
      return !again;
    },

    /** The platform has another request under this id, so what that run asks is not for this turn. */
    replace(turn: ITurn): void {
      end(turn, () => {
        drops.abandoned(turn.run, true);
        renew(turn);
      });
    },

    /** Nothing more is expected of the run. */
    giveUp(turn: ITurn, reason: TErrorCode): void {
      end(turn, () => {
        drops.abandoned(turn.run, turn.state === 'sent');
        fail(turn, reason);
      });
    },

    /** The person wants no answer, or took the words back. */
    stop(turn: ITurn): void {
      end(turn, () => {
        drops.abandoned(turn.run, turn.state === 'sent');
        const made = store.made(turn.run);
        if (made.changed) answer(turn, made, { text: ownOf(made, 'stopped') });
        store.end(turn, 'stopped', core.now());
      });
    },
  };
}
