/** The person's reservation, words, progress and answers around the durable run caller. */
import { createCaller, pauseAfter, type ICall } from '@robota-sdk/agent-platform/caller';
import { PlatformApiError, type ISubmitRunBody } from '@robota-sdk/agent-platform/client';
import {
  AGENT_RUN,
  answerWith,
  askedOf,
  stepsOf,
  type IAgentRunRequest,
  type IAgentRunResult,
  type TAgentRun,
} from '@robota-sdk/agent-platform-robota/contract';

import type { TErrorCode } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { IHost, IPorts } from '../person/ports';
import { isUsedUp } from './amounts';
import type { TPreviews } from './browser';
import type { TDrops } from './drops';
import type { TEnds } from './ends';
import { PATIENCE_MS, type TInput } from './input';
import { faultOf } from './outside';
import { doingOf, readsWeb } from './run';
import type { ITurn, TLane, TStore } from './store';

/** A request this old tells the wrong time. */
const STALE_MS = 2 * 60_000;
const REST_MS = 1_000;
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
  previews: TPreviews;
  drops: TDrops;
  closed: () => boolean;
  /** Longer than any one call takes: then the alarm looks whether somebody still works on the turn. */
  lookAgainMs: number;
}

type TOpen = ITurn & ICall;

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

  /** A day's refusal can outlast the usual patience of a person's first run. */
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

  /** Reserves, then keeps the request as things are after that: deleted memories cannot return in it. */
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
      ports.mcpApprovals.snapshot(turn.run, [
        ...(composed.request.mcpServers ?? []), ...(composed.personalServices ?? []),
      ]);
      ports.companions.snapshot(turn.run, composed.companionAliases);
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

  const open = (): TOpen | undefined => {
    const turn = store.open(lane);
    return turn && (turn.state === 'new' || turn.state === 'ready' || turn.state === 'sent')
      ? { ...turn, state: turn.state, body: turn.request }
      : undefined;
  };

  function currentConnections(turn: ITurn): boolean {
    try {
      const body = JSON.parse(turn.request) as ISubmitRunBody;
      const request = body.request as Pick<IAgentRunRequest, 'mcpServers' | 'web'>;
      // Keep a submitted destination pinned. If access was withdrawn, resolve an ambiguous
      // submission through the caller's retirement protocol before composing anything else.
      if (request.web?.browserHost === 'test' && !ports.profile.get().testBrowserAllowed) return false;
      return ports.mcpApprovals.current(turn.run, request.mcpServers ?? []) &&
        ports.companions.current(turn.run);
    } catch {
      return false;
    }
  }

  const caller = createCaller<
    TOpen,
    Parameters<TStore['keepResults']>[2],
    NonNullable<ReturnType<TStore['results']>>,
    TAgentRun
  >({
    ground: { now: core.now, change: core.change, beside: core.beside, log: host.log },
    what: `answering: ${lane}`,
    closed,
    lookAgainMs,
    client: {
      putRun: (id, body) => host.platform.putRun<IAgentRunResult>(id, body),
      getRun: (id, wait) => host.platform.getRun<IAgentRunResult>(id, wait),
      answerRun: (id, answer) => host.platform.answerRun<IAgentRunResult>(id, answer),
      retireRun: (id, body) => host.platform.retireRun(id, body),
    },
    rows: {
      open,
      still: (turn) => store.still(turn) !== undefined,
      set(turn, change) {
        const values: Parameters<TStore['set']>[1] = {};
        if (change.state !== undefined) values.state = change.state;
        if (change.body !== undefined) values.request = change.body;
        if (change.tries !== undefined) values.tries = change.tries;
        if (change.tryAt !== undefined) values.try_at = change.tryAt;
        store.set(turn.id, values);
      },
      kept: store.results,
      keep: store.keepResults,
      nextAt: store.nextTry,
    },
    host: {
      prepare,
      isCurrent: (turn) =>
        core.now() - turn.composedAt <= STALE_MS && core.revs().memory === turn.memoryRev &&
        currentConnections(turn),
      refresh: ends.refresh,
      ready(turn, run) {
        parts.previews.observe(turn, run);
        const action = run.action;
        if (!action) return true;
        const calls = askedOf(run)?.toolCalls ?? [];
        const ready = calls.map((call) =>
          call.server !== undefined || call.name.startsWith('personal_')
            ? ports.mcpApprovals.ensure(turn.run, action.id, action.expiresAt, call)
            : ports.companions.handles(turn.run, call.name)
              ? ports.companions.ensure(turn.run, action.id, action.expiresAt, call)
              : true,
        );
        if (ready.every(Boolean)) return true;
        store.set(turn.id, { try_at: Math.min(core.now() + lookAgainMs, turn.giveUpAt) });
        return false;
      },
      carryOut(turn, run) {
        const calls = askedOf(run)?.toolCalls ?? [];
        const refs = ports.agent.refs(turn.refs);
        const local = ports.agent.carryOut(calls.filter((call) =>
          call.server === undefined && !call.name.startsWith('personal_') && !ports.companions.handles(turn.run, call.name),
        ), {
          run: turn.run,
          turn: turn.id,
          startedAt: turn.composedAt,
          web: readsWeb(run),
          refs,
        });
        const done = new Map(local.map((one) => [one.toolCallId, one]));
        const doing = new Map(calls.map(({ id, name }) => [id, ports.agent.doing(name)]));
        store.set(turn.id, {
          refs: refs.keep(),
          doing: [...doing.values()].findLast(Boolean) ?? null,
          query: null,
          reason: null,
        });
        return calls.map((call) => {
          if (call.server === undefined && call.name.startsWith('personal_'))
            return ports.mcpApprovals.personalResult(turn.run, run.action?.id ?? '', call);
          if (call.server === undefined && ports.companions.handles(turn.run, call.name))
            return ports.companions.result(turn.run, run.action?.id ?? '', call);
          if (call.server !== undefined) {
            const decision = ports.mcpApprovals.decision(turn.run, run.action?.id ?? '', call);
            return {
              ...decision,
              changed: false,
              refused: !decision.approve,
              entries: [],
              memories: [],
              actions: [],
              external: decision.approve,
            };
          }
          const one = done.get(call.id);
          if (!one) throw new Error('A local tool call has no result');
          const isChange = doing.get(one.toolCallId) !== 'recalling';
          const isRefused = one.isError === true;
          return { ...one, changed: isChange && !isRefused, refused: isChange && isRefused };
        });
      },
      answerOf: answerWith,
      moved(turn, run) {
        const now = doingOf(run, (tool) => ports.agent.doing(tool));
        const steps = stepsOf(run).length;
        const captured = parts.previews.observe(turn, run);
        if (captured || turn.reason || now.doing !== turn.doing || now.query !== turn.query || turn.tries > 0)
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
      },
      over(turn, run) {
        if (run.status !== 'succeeded')
          host.log('run ended', {
            status: run.status,
            reason: run.error?.reason ?? run.error?.code,
          });
        return ends.over(turn, run);
      },
      taken: ends.replace,
      held(turn, error) {
        const { final, reason, resetsAt } = faultOf(error);
        const [code, status] = error instanceof PlatformApiError ? [error.code, error.status] : [];
        host.log('turn held', { lane, state: turn.state, code: code ?? 'unknown', status });
        if (!final) return pause(turn, reason, resetsAt);
        ends.giveUp(turn, reason);
        return true;
      },
      giveUp: (turn) => ends.giveUp(turn, turn.reason ?? 'unavailable'),
      stop: ends.stop,
      abandoned: (run) => drops.abandoned(run, true),
    },
  });

  return {
    ...caller,
    stop(id: string): void {
      const turn = open();
      if (turn?.id === id) caller.stop(turn);
    },
  };
}
