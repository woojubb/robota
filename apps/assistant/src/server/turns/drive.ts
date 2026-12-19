/**
 * Takes an open turn from one state to the next. Each round begins from what is stored and stores what it
 * learned in one step, so an object that was lost in between goes on where it was: the same request under
 * the same id, the kept results of calls that were carried out, or the end that was not written down.
 */
import { PlatformApiError, type ISubmitRunBody } from '@robota-sdk/agent-platform/client';
import {
  AGENT_RUN,
  answerWith,
  askedOf,
  isOver,
  stepsOf,
  type IAgentRunResult,
  type IAgentToolCall,
  type IAgentToolOutput,
  type TAgentRun,
} from '@robota-sdk/agent-platform-robota/contract';

import type { TErrorCode } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { IHost, IPorts } from '../person/ports';
import { isUsedUp } from './amounts';
import { createBeside } from './beside';
import type { TDrops } from './drops';
import type { TEnds } from './ends';
import { PATIENCE_MS, type TInput } from './input';
import { faultOf, isRefusal, noneWhenGone, pauseAfter } from './outside';
import { doingOf, readsWeb } from './run';
import type { ITurn, TLane, TStore } from './store';

/** How long the platform holds a question about a run that has not moved. */
const WAIT_SECONDS = 20;
/** Before a run that did not move in that time is asked about again. */
const REST_MS = 1_000;
/** A request this old tells the wrong time. */
const STALE_MS = 2 * 60_000;

const DAY_MS = 86_400_000;

/** Days are UTC, like the platform's. */
const nextDay = (now: number): number => (Math.floor(now / DAY_MS) + 1) * DAY_MS;

export interface IDriveParts {
  core: ICore;
  ports: IPorts;
  host: IHost;
  store: TStore;
  input: TInput;
  ends: TEnds;
  drops: TDrops;
  closed: () => boolean;
  /** Longer than any one call takes: then the alarm looks whether somebody still works on the turn. */
  lookAgainMs: number;
}

export function createDrive(lane: TLane, parts: IDriveParts) {
  const { core, ports, host, store, input, ends, drops, closed, lookAgainMs } = parts;
  /** The run as it was last seen, to notice that it stands still. */
  let seen = '';

  /** Writes on the turn unless it was stopped meanwhile. */
  function write(turn: ITurn, change: Parameters<TStore['set']>[1]): void {
    core.change(() => {
      if (store.still(turn)) store.set(turn.id, change);
    });
  }

  /**
   * `false`, as every round that has nothing more to do before the next alarm. `resetsAt`: the day is used
   * up until then. It is tried before that too, since what others reserved may come back; but the person
   * is told that it goes on when the day starts over, so their patience is counted from there. Only a second
   * run is not worth a day: the turn ends with what its first one leaves to say.
   */
  function pause(turn: ITurn, reason: TErrorCode, resetsAt?: number): boolean {
    if (turn.undone && resetsAt !== undefined) {
      ends.giveUp(turn, reason);
      return true;
    }
    const now = core.now();
    const isTheirs = turn.lane === 'asked' && resetsAt !== undefined;
    const giveUpAt = isTheirs ? Math.max(turn.giveUpAt, resetsAt + PATIENCE_MS) : turn.giveUpAt;
    const at = Math.min(
      now + pauseAfter(turn.tries),
      Math.max(resetsAt ?? giveUpAt, now + REST_MS),
      giveUpAt,
    );
    write(turn, {
      reason,
      tries: turn.tries + 1,
      try_at: at,
      give_up_at: giveUpAt,
      doing: null,
      query: null,
    });
    return false;
  }

  /** Reserves, and composes as things are after that: what was deleted meanwhile is not in it. */
  async function prepare(turn: ITurn): Promise<boolean> {
    if (turn.work && isUsedUp(core)) {
      ends.giveUp(turn, 'person_daily_limit');
      return true;
    }
    const first = input.compose(turn);
    if (!first) {
      ends.stop(turn);
      return true;
    }
    const { units, searches } = first;
    const granted = await host.service.reserve({ run: turn.run, lane, units, searches });
    if (closed()) return false;
    if (granted === 'day_used') return pause(turn, 'service_daily_limit', nextDay(core.now()));
    core.change(() => {
      if (!store.still(turn)) return;
      const composed = input.compose(turn, Math.min(granted.searches, searches));
      if (!composed) return;
      store.set(turn.id, {
        state: 'ready',
        request: JSON.stringify({
          capability: AGENT_RUN,
          request: composed.request,
          endUserId: host.endUser(),
        } satisfies ISubmitRunBody),
        refs: composed.refs,
        searches: composed.searches,
        composed_at: core.now(),
        memory_rev: core.revs().memory,
      });
    });
    return true;
  }

  const found = (turn: ITurn): Promise<TAgentRun | undefined> =>
    host.platform.getRun<IAgentRunResult>(turn.run).catch(noneWhenGone);

  async function put(turn: ITurn): Promise<TAgentRun> {
    try {
      return await host.platform.putRun(turn.run, JSON.parse(turn.request) as ISubmitRunBody);
    } finally {
      // Stopped while it was on its way: it was looked for then, and may have come only now.
      if (!closed() && !store.still(turn)) core.change(() => drops.abandoned(turn.run, true));
    }
  }

  /** The same body under the same id, until it has arrived; composed anew only when it never did. */
  async function submit(turn: ITurn): Promise<boolean> {
    const stale = core.now() - turn.composedAt > STALE_MS;
    let run: TAgentRun | undefined;
    if (stale || core.revs().memory !== turn.memoryRev) {
      run = await found(turn);
      if (!run) {
        write(turn, { state: 'new', request: null });
        return true;
      }
    }
    try {
      run ??= await put(turn);
    } catch (error) {
      if (!isRefusal(error, 'run_conflict')) throw error;
      ends.replace(turn);
      return false;
    }
    write(turn, { state: 'sent', reason: null });
    return follow(turn.id, run);
  }

  /** Each call is carried out in one step with the note of what came of it, so never a second time. */
  function carryOut(
    turn: ITurn,
    run: TAgentRun,
    action: string,
    calls: readonly IAgentToolCall[],
  ): IAgentToolOutput<string>[] {
    return core.change(() => {
      const refs = ports.agent.refs(turn.refs);
      const done = ports.agent.carryOut(calls, {
        run: turn.run,
        turn: turn.id,
        startedAt: turn.composedAt,
        web: readsWeb(run),
        refs,
      });
      const doing = new Map(calls.map(({ id, name }) => [id, ports.agent.doing(name)]));
      store.keepResults(
        turn.run,
        action,
        done.map((one) => {
          const isChange = doing.get(one.toolCallId) !== 'recalling';
          const isRefused = one.isError === true;
          return { ...one, changed: isChange && !isRefused, refused: isChange && isRefused };
        }),
      );
      store.set(turn.id, {
        refs: refs.keep(),
        doing: [...doing.values()].findLast(Boolean) ?? null,
        query: null,
        reason: null,
      });
      return store.results(turn.run, action) ?? [];
    });
  }

  async function act(turn: ITurn, run: TAgentRun): Promise<boolean> {
    const { id: actionId, toolCalls } = askedOf(run) ?? { id: '', toolCalls: [] };
    const results = store.results(turn.run, actionId) ?? carryOut(turn, run, actionId, toolCalls);
    const answer = answerWith(results);
    const next: TAgentRun = await host.platform.answerRun(turn.run, { actionId, answer });
    write(turn, { tries: 0, reason: null });
    return follow(turn.id, next);
  }

  /** What to do about the run as it is now. */
  async function follow(id: string, run: TAgentRun): Promise<boolean> {
    const turn = store.byId(id);
    if (closed() || turn?.state !== 'sent') return true;
    if (isOver(run)) {
      if (run.status !== 'succeeded')
        host.log('run ended', { status: run.status, reason: run.error?.reason ?? run.error?.code });
      return ends.over(turn, run);
    }
    if (run.status === 'requires_action') return act(turn, run);
    const now = doingOf(run, (tool) => ports.agent.doing(tool));
    const steps = stepsOf(run).length;
    if (turn.reason || now.doing !== turn.doing || now.query !== turn.query || turn.tries > 0)
      write(turn, {
        reason: null,
        doing: now.doing,
        query: now.query ?? null,
        ...(steps > 0 ? { tries: 0 } : {}),
      });
    const sight = `${run.id} ${run.status} ${steps}`;
    if (sight !== seen) {
      seen = sight;
      return true;
    }
    write(turn, { try_at: Math.min(core.now() + REST_MS, turn.giveUpAt) });
    return false;
  }

  function held(turn: ITurn, error: unknown): boolean {
    const { final, reason, resetsAt } = faultOf(error);
    const [code, status] = error instanceof PlatformApiError ? [error.code, error.status] : [];
    host.log('turn held', { lane, state: turn.state, code: code ?? 'unknown', status });
    if (!final) return pause(turn, reason, resetsAt);
    ends.giveUp(turn, reason);
    return true;
  }

  async function round(): Promise<boolean> {
    const turn = store.open(lane);
    if (!turn) return false;
    const now = core.now();
    if (now >= turn.giveUpAt) {
      ends.giveUp(turn, turn.reason ?? 'unavailable');
      return true;
    }
    if (turn.tryAt < now + lookAgainMs / 2) write(turn, { try_at: now + lookAgainMs });
    try {
      if (turn.state === 'new') return await prepare(turn);
      if (turn.state === 'ready') return await submit(turn);
      return await follow(turn.id, await host.platform.getRun(turn.run, WAIT_SECONDS));
    } catch (error) {
      if (closed()) return false;
      // The turn may have come a state further before it failed, or have been stopped meanwhile.
      const left = store.open(lane);
      return left?.run === turn.run ? held(left, error) : true;
    }
  }

  const work = createBeside(core, `answering: ${lane}`, closed, round);
  return {
    go: work.go,
    idle: work.idle,
    wake(now: number): void {
      const turn = store.open(lane);
      if (!turn || turn.tryAt > now) return;
      core.change(() => store.set(turn.id, { try_at: now + lookAgainMs }));
      work.go();
    },
  };
}
