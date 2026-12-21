/** A persisted request advances one outside call at a time, from its row after every loss. */
import type {
  IAnswerRunBody,
  IRetireRunView,
  IRunView,
  ISubmitRunBody,
} from '../contracts/index.js';
import { createBeside, type ICallerGround } from './beside.js';
import { isRefusal, noneWhenGone } from './outside.js';

const WAIT_SECONDS = 20;

/** The row belongs to the host. A ready body must be the exact body sent on every attempt. */
export interface ICall {
  id: string;
  state: 'new' | 'ready' | 'sent';
  run: string;
  body: string;
  tries: number;
  tryAt: number;
  giveUpAt: number;
}

export interface ICallerParts<C extends ICall, TEffect, TKept, R extends IRunView> {
  ground: ICallerGround;
  what: string;
  closed(): boolean;
  lookAgainMs: number;
  client: {
    putRun(id: string, body: ISubmitRunBody): Promise<R>;
    getRun(id: string, waitSeconds?: number): Promise<R>;
    answerRun(id: string, answer: IAnswerRunBody): Promise<R>;
    retireRun(id: string, body: ISubmitRunBody): Promise<IRetireRunView>;
  };
  rows: {
    open(): C | undefined;
    still(call: C): boolean;
    set(call: C, change: Partial<Pick<ICall, 'state' | 'body' | 'tries' | 'tryAt'>>): void;
    kept(run: string, action: string): TKept | undefined;
    keep(run: string, action: string, effect: TEffect): void;
    nextAt(): number | undefined;
  };
  host: {
    /** Reserve and keep a composed request. Returns whether work can go on now. */
    prepare(call: C): Promise<boolean>;
    /** A stale request may be replaced only after its original run id is fenced. */
    isCurrent(call: C): boolean;
    /** Release a fenced id's reservation and compose under a fresh id. */
    refresh(call: C): void;
    /** Keep a caller-owned decision before any effects of this action run. False leaves it waiting. */
    ready?(call: C, run: R): boolean;
    /** Effects are synchronous and run inside the same transaction as `rows.keep`. */
    carryOut(call: C, run: R): TEffect;
    answerOf(kept: TKept): unknown;
    /** Returns whether the observed run has moved enough to look again immediately. */
    moved(call: C, run: R): boolean;
    /** Returns whether the caller should continue now, after storing its end. */
    over(call: C, run: R): boolean;
    /** The id belongs to another request; release only our reservation. */
    taken(call: C): void;
    /** An error either schedules the same run again or ends the call. */
    held(call: C, error: unknown): boolean;
    giveUp(call: C): void;
    stop(call: C): void;
    /** A stopped call may still have arrived after its request was sent. */
    abandoned(run: string): void;
  };
}

export function createCaller<C extends ICall, TEffect, TKept, R extends IRunView>({
  ground,
  what,
  closed,
  lookAgainMs,
  client,
  rows,
  host,
}: ICallerParts<C, TEffect, TKept, R>) {
  const found = (call: C): Promise<R | undefined> => client.getRun(call.run).catch(noneWhenGone);

  async function put(call: C): Promise<R> {
    let conflicted = false;
    try {
      return await client.putRun(call.run, JSON.parse(call.body) as ISubmitRunBody);
    } catch (error) {
      conflicted = isRefusal(error, 'run_conflict');
      throw error;
    } finally {
      // An uncertain submission may have arrived; a definitive conflict belongs to another request.
      if (!conflicted && !closed() && !rows.still(call))
        ground.change(() => host.abandoned(call.run));
    }
  }

  async function submit(call: C): Promise<boolean> {
    let run: R | undefined;
    if (!host.isCurrent(call)) {
      let present: boolean;
      try {
        present = (await client.retireRun(call.run, JSON.parse(call.body) as ISubmitRunBody))
          .present;
      } catch (error) {
        if (!isRefusal(error, 'run_conflict')) throw error;
        host.taken(call);
        return false;
      }
      if (!present) {
        ground.change(() => {
          if (rows.still(call)) host.refresh(call);
        });
        return true;
      }
      run = await found(call);
      if (!run) {
        ground.change(() => {
          if (rows.still(call)) host.refresh(call);
        });
        return true;
      }
    }
    try {
      run ??= await put(call);
    } catch (error) {
      if (!isRefusal(error, 'run_conflict')) throw error;
      host.taken(call);
      return false;
    }
    ground.change(() => {
      if (rows.still(call)) rows.set(call, { state: 'sent' });
    });
    return follow(call.id, run);
  }

  async function act(call: C, run: R): Promise<boolean> {
    const action = run.action;
    if (!action) throw new Error('A run waiting for an action did not name it');
    let kept = rows.kept(call.run, action.id);
    if (kept === undefined) {
      kept = ground.change(() => {
        if (host.ready && !host.ready(call, run)) return undefined;
        const effect = host.carryOut(call, run);
        rows.keep(call.run, action.id, effect);
        const saved = rows.kept(call.run, action.id);
        if (saved === undefined) throw new Error('The action was not kept');
        return saved;
      });
      if (kept === undefined) return false;
    }
    const next = await client.answerRun(call.run, {
      actionId: action.id,
      answer: host.answerOf(kept),
    });
    ground.change(() => {
      if (rows.still(call)) rows.set(call, { tries: 0 });
    });
    return follow(call.id, next);
  }

  async function follow(id: string, run: R): Promise<boolean> {
    const call = rows.open();
    if (closed() || call?.id !== id || call.state !== 'sent') return true;
    if (run.status === 'succeeded' || run.status === 'failed' || run.status === 'cancelled')
      return host.over(call, run);
    if (run.status === 'requires_action') return act(call, run);
    return host.moved(call, run);
  }

  async function round(): Promise<boolean> {
    const call = rows.open();
    if (!call) return false;
    const now = ground.now();
    if (now >= call.giveUpAt) {
      host.giveUp(call);
      return true;
    }
    if (call.tryAt < now + lookAgainMs / 2)
      ground.change(() => {
        if (rows.still(call)) rows.set(call, { tryAt: now + lookAgainMs });
      });
    try {
      if (call.state === 'new') return await host.prepare(call);
      if (call.state === 'ready') return await submit(call);
      return await follow(call.id, await client.getRun(call.run, WAIT_SECONDS));
    } catch (error) {
      if (closed()) return false;
      const left = rows.open();
      return left?.run === call.run ? host.held(left, error) : true;
    }
  }

  const work = createBeside(ground, what, closed, round);
  return {
    go: work.go,
    idle: work.idle,
    nextAt: rows.nextAt,
    stop: host.stop,
    wake(now: number): void {
      const call = rows.open();
      if (!call || call.tryAt > now) return;
      ground.change(() => {
        if (rows.still(call)) rows.set(call, { tryAt: now + lookAgainMs });
      });
      work.go();
    },
  };
}
