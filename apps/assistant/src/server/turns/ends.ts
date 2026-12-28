/** How a turn ends, each time in one step: its answer, a failure the person learns of, or a stop. */
import { useOf, type TAgentRun } from '@robota-sdk/agent-platform-robota/contract';
import { pauseAfter } from '@robota-sdk/agent-platform/caller';
import { cut, textOf } from '@robota-sdk/service-kit';

import type { TErrorCode } from '../../shared/contract';
import { voiceFor, words } from '../messages/thread';
import type { ICore } from '../person/core';
import type { INewItem, IPorts, TCardRef } from '../person/ports';
import { isUsedUp } from './amounts';
import type { TPreviews } from './browser';
import type { TDrops } from './drops';
import type { TInput } from './input';
import { addressesIn, failureOf, foundBy, readsWeb, shownSources, wasLeftAlone } from './run';
import { answerOf } from './said';
import type { IMade, ISaid, ITurn, TStore } from './store';

const ANSWER_CHARS = 20_000;
/** So long a second run may take in all, also while nobody is there to do it: there is an answer already. */
const SECOND_RUN_MS = 5 * 60_000;

export type TEnds = ReturnType<typeof createEnds>;

/** What is said when something was changed and nothing of it can be shown, such as a way of speaking. */
const UNSEEN = { saved: 'changed', stopped: 'stoppedUnseen', done: 'doneUnseen' } as const;

export function createEnds(
  core: ICore,
  ports: IPorts,
  store: TStore,
  drops: TDrops,
  input: TInput,
  previews: TPreviews,
) {
  const own = () => voiceFor(ports.profile.get());
  /** While all there is are cards nothing was done yet, and the words must not say that it was. */
  function ownOf({ entries, memories, actions }: IMade, how: keyof typeof UNSEEN): string {
    if (entries.length + memories.length > 0) return own()[how];
    return own()[actions.length > 0 ? 'waiting' : UNSEEN[how]];
  }

  /** Every end is one step of the database, and none when somebody else ended the turn meanwhile. */
  function end(turn: ITurn, how: () => void, result?: TAgentRun): void {
    core.change(() => {
      if (!store.still(turn)) return;
      const succeeded = result?.status === 'succeeded' && result.id === turn.run;
      if (succeeded) previews.observe(turn, result);
      how();
      previews.end(turn, succeeded && store.byId(turn.id)?.state === 'done');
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

  /**
   * What the page says beside an answer that nothing stands behind. One mark: to one that promises to speak
   * up, the person can put it on the agenda.
   */
  function markOf(
    text: string,
    made: IMade,
    isUntrue: boolean,
  ): Pick<INewItem, 'notOnAgenda' | 'unchanged'> {
    if (made.entries.length === 0 && ports.agent.promises(text)) return { notOnAgenda: true };
    return isUntrue ? { unchanged: true } : {};
  }

  /** The answer of a run as it was given. `isUntrue`: it says that it did something, and nothing was done. */
  function tell(
    turn: ITurn,
    made: IMade,
    { text, used, sources, cut: short }: ISaid,
    isUntrue: boolean,
    retainRequest = false,
  ): void {
    answer(turn, made, {
      text: text || ownOf(made, 'done'),
      used,
      sources,
      ...(short ? { cut: short } : {}),
      ...markOf(text, made, isUntrue),
    });
    store.end(turn, 'done', core.now(), undefined, retainRequest);
  }

  /**
   * What was saved stays and is shown, and nothing offers to do it a second time. A second run leaves the
   * first answer, which may have been true and only sounded like more: it is shown with its mark. Otherwise
   * the words keep their place and can be asked again, and the conversation says so.
   */
  function fail(turn: ITurn, reason: TErrorCode, retainRequest = false): void {
    if (turn.work) {
      store.end(turn, 'failed', core.now(), reason, retainRequest);
      ports.own.ended(turn.work, { failed: reason });
      return;
    }
    const made = store.made(turn.run);
    if (made.external) {
      if (made.changed) answer(turn, made, { text: own().externalUncertain });
      else say(turn, { cause: 'notice', text: own().externalUncertain });
      store.end(turn, 'done', core.now(), undefined, retainRequest);
      return;
    }
    if (made.changed) {
      answer(turn, made, { text: ownOf(made, 'saved') });
      store.end(turn, 'done', core.now(), undefined, retainRequest);
      return;
    }
    if (turn.undone) return tell(turn, made, turn.undone, true, retainRequest);
    store.end(turn, 'failed', core.now(), reason, retainRequest);
    say(turn, { cause: 'notice', text: own().failed });
  }

  /** The only addresses an answer may lead to; whatever it likes when nobody outside had a say in it. */
  function known(turn: ITurn, run: TAgentRun): string[] | undefined {
    if (!readsWeb(run)) return undefined;
    const theirs = turn.work ? [turn.work.title] : input.wordsOf(turn.id).map(({ text }) => text);
    return [...foundBy(run, turn.request).map(({ url }) => url), ...theirs.flatMap(addressesIn)];
  }

  /** The same words go to a second run at once, which is told what the first one only said. */
  function onceMore(turn: ITurn, said: ISaid): void {
    const now = core.now();
    store.forgetCalls(turn.run);
    store.set(turn.id, {
      state: 'new',
      run: core.newId(),
      request: null,
      undone: JSON.stringify({ ...said, memoryRev: core.revs().memory }),
      doing: null,
      query: null,
      reason: null,
      tries: 0,
      try_at: now,
      give_up_at: Math.min(turn.giveUpAt, now + SECOND_RUN_MS),
    });
  }

  function succeed(turn: ITurn, run: TAgentRun): void {
    const attempts = core.sql.all(`SELECT DISTINCT server, url, state FROM connection_attempts
      WHERE run = ? AND (state != 'done' OR output IS NOT NULL)`, turn.run);
    if (attempts.some((row) => row['state'] !== 'done')) return fail(turn, 'unavailable');
    const refs = ports.agent.refs(turn.refs);
    const { text, used } = ports.agent.read(answerOf(run), refs, known(turn, run));
    const local = ports.companions.successfulSources(run.id);
    const named = local.length > 0
      ? `\n${words[ports.profile.locale()].companionSource}: ${local.join(', ')}`
      : '';
    const shownText = cut(text, Math.max(0, ANSWER_CHARS - named.length));
    const shown = shownText + named;
    const sources = [
      ...attempts.map((row) => ({ title: textOf(row, 'server'), url: textOf(row, 'url') })),
      ...shownSources(run, turn.request),
    ].slice(0, 8);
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
    const isCut = run.result?.cut === true || shownText.length < text.length;
    const said: ISaid = { text: shown, used, sources, ...(isCut ? { cut: true } : {}) };
    const isUntrue = !made.changed && !made.external && ports.agent.claims(shown, made);
    // What holds for a run that read the web would have to hold for the second one, which knows nothing of it.
    const mayRepeat = !turn.undone && !readsWeb(run) && !made.external && !isUsedUp(core);
    if (isUntrue && mayRepeat) return onceMore(turn, said);
    tell(turn, made, said, isUntrue);
  }

  /** The same words again as a run of its own. A fenced stale request can resume at once. */
  function renew(turn: ITurn, immediate = false): void {
    store.forgetCalls(turn.run);
    store.set(turn.id, {
      state: 'new',
      run: core.newId(),
      request: null,
      doing: null,
      query: null,
      reason: immediate ? null : 'unavailable',
      tries: immediate ? 0 : turn.tries + 1,
      try_at: immediate ? core.now() : Math.min(core.now() + pauseAfter(turn.tries), turn.giveUpAt),
    });
  }

  return {
    /** The run is over. `false`: the turn is not, and waits a little. */
    over(turn: ITurn, run: TAgentRun): boolean {
      const effects = store.made(turn.run);
      const again = wasLeftAlone(run) && !effects.changed && !effects.external;
      end(turn, () => {
        if (run.id === turn.run) ports.connections.recordResults(run, turn.request);
        ports.mcpApprovals.cancelRun(turn.run);
        ports.mcpApprovals.finishRun(turn.run);
        drops.finished(turn.run, useOf(run));
        if (run.status === 'succeeded') succeed(turn, run);
        else if (again) renew(turn);
        else fail(turn, failureOf(run));
      }, run);
      return !again;
    },

    /** The platform has another request under this id, so what that run asks is not for this turn. */
    replace(turn: ITurn): void {
      end(turn, () => {
        ports.mcpApprovals.cancelRun(turn.run);
        ports.mcpApprovals.finishRun(turn.run);
        drops.taken(turn.run);
        renew(turn);
      });
    },

    /** The old id is fenced and absent, so release its reservation and compose under a fresh id now. */
    refresh(turn: ITurn): void {
      end(turn, () => {
        ports.mcpApprovals.cancelRun(turn.run);
        ports.mcpApprovals.finishRun(turn.run);
        drops.taken(turn.run);
        renew(turn, true);
      });
    },

    /** Nothing more is expected of the run. */
    giveUp(turn: ITurn, reason: TErrorCode): void {
      end(turn, () => {
        ports.mcpApprovals.cancelRun(turn.run);
        ports.mcpApprovals.finishRun(turn.run);
        drops.abandoned(turn.run, turn.state === 'sent');
        fail(turn, reason, turn.state === 'ready' || turn.state === 'sent');
      });
    },

    /** The person wants no answer, or took the words back. */
    stop(turn: ITurn): void {
      end(turn, () => {
        ports.mcpApprovals.cancelRun(turn.run);
        ports.mcpApprovals.finishRun(turn.run);
        drops.abandoned(turn.run, turn.state === 'sent');
        const made = store.made(turn.run);
        if (made.external) {
          if (made.changed) answer(turn, made, { text: own().externalUncertain });
          else say(turn, { cause: 'notice', text: own().externalUncertain });
        }
        else if (made.changed) answer(turn, made, { text: ownOf(made, 'stopped') });
        store.end(
          turn,
          'stopped',
          core.now(),
          undefined,
          turn.state === 'ready' || turn.state === 'sent',
        );
      });
    },
  };
}
