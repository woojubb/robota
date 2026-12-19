/** How a turn ends, each time in one step: its answer, a failure the person learns of, or a stop. */
import { cut, type IPlatformRun } from '@robota-sdk/service-kit';

import type { TErrorCode } from '../../shared/contract';
import { voiceFor } from '../messages/thread';
import type { ICore } from '../person/core';
import type { INewItem, IPorts, TCardRef } from '../person/ports';
import type { TDrops } from './drops';
import type { TInput } from './input';
import { pauseAfter } from './outside';
import { answerOf, failureOf, sourcesOf, useOf, wasLeftAlone } from './run';
import type { IMade, ITurn, TStore } from './store';

const ANSWER_CHARS = 20_000;

export type TEnds = ReturnType<typeof createEnds>;

const changedSomething = ({ entries, memories, actions }: IMade): boolean =>
  entries.length + memories.length + actions.length > 0;

export function createEnds(
  core: ICore,
  ports: IPorts,
  store: TStore,
  drops: TDrops,
  input: TInput,
) {
  const own = () => voiceFor(ports.profile.get());
  /** While all there is are cards nothing was done yet, and the words must not say that it was. */
  const ownOf = ({ entries, memories }: IMade, how: 'saved' | 'stopped' | 'done') =>
    own()[entries.length + memories.length > 0 ? how : 'waiting'];

  /** Every end is one step of the database, and none when somebody else ended the turn meanwhile. */
  function end(turn: ITurn, how: () => void): void {
    core.change(() => {
      if (!store.still(turn)) return;
      how();
      if (turn.lane === 'asked') input.begin();
    });
  }

  /** Puts a message of the assistant down, and tells the person when no page of theirs is open. */
  function say(turn: ITurn, item: Pick<INewItem, 'cause' | 'text'> & Partial<INewItem>): void {
    ports.thread.add({
      who: 'assistant',
      turn: turn.id,
      ...item,
      ...(ports.delivery.isLooking() ? {} : { deliver: { urgency: 'own' } }),
    });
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
    if (item.used?.length) ports.memory.link(item.used, turn.id, 'used');
    if (made.memories.length > 0) ports.memory.link(made.memories, turn.id, 'noted');
    say(turn, { cause: 'answer', noted: made.memories, cards, ...item });
  }

  /**
   * What was saved stays and is shown, and nothing offers to do it a second time. Otherwise the words keep
   * their place and can be asked again; who does not see that here is told.
   */
  function fail(turn: ITurn, reason: TErrorCode): void {
    if (turn.work) {
      store.end(turn, 'failed', core.now(), reason);
      ports.own.ended(turn.work, { failed: reason });
      return;
    }
    const made = store.made(turn.run);
    if (changedSomething(made)) {
      answer(turn, made, { text: ownOf(made, 'saved') });
      store.end(turn, 'done', core.now());
      return;
    }
    store.end(turn, 'failed', core.now(), reason);
    const looking = ports.delivery.isLooking();
    // Words that wait open the next turn, which then stands where this failure would be seen.
    if (!looking || ports.thread.waiting().length > 0)
      say(turn, { cause: 'notice', text: own().failed });
  }

  function succeed(turn: ITurn, run: IPlatformRun): void {
    const whole = answerOf(run);
    const { text, used } = ports.agent.read(whole, ports.agent.refs(turn.refs));
    const shown = cut(text, ANSWER_CHARS);
    const sources = sourcesOf(run);
    if (turn.work) {
      if (shown === '') return fail(turn, 'unavailable');
      store.end(turn, 'done', core.now());
      return ports.own.ended(turn.work, {
        text: shown,
        ...(sources.length > 0 ? { sources } : {}),
      });
    }
    const made = store.made(turn.run);
    if (shown === '' && !changedSomething(made)) return fail(turn, 'unavailable');
    answer(turn, made, {
      text: shown || ownOf(made, 'done'),
      used,
      sources,
      ...(run.result?.cut === true || shown.length < text.length ? { cut: true } : {}),
      ...(made.entries.length === 0 && ports.agent.promises(shown) ? { notOnAgenda: true } : {}),
    });
    store.end(turn, 'done', core.now());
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
      const again = wasLeftAlone(run) && !changedSomething(store.made(turn.run));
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
        if (changedSomething(made)) answer(turn, made, { text: ownOf(made, 'stopped') });
        store.end(turn, 'stopped', core.now());
      });
    },
  };
}
