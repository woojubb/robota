/**
 * A turn's life: a visitor message becomes a run on the platform, the run's tool calls are answered
 * here, a message for the owner waits for the visitor's decision, and the run's end becomes the reply.
 * A turn is advanced by whoever reads it, so one whose reader went away still finishes correctly when
 * it is read later, and two readers racing end up in the same place.
 */
import type { IDecisionBody, ITurnView, TErrorCode, TLocale } from '../shared/contract';
import { LIMITS } from '../shared/contract';
import {
  ALREADY_ANSWER,
  CAPABILITY,
  DECLINED_ANSWER,
  INCOMPLETE_ANSWER,
  LEAVE_TOOL,
  MAX_MODEL_CALLS,
  MAX_OUTPUT_TOKENS,
  SEARCH_TOOL,
  SENT_ANSWER,
  UNKNOWN_ANSWER,
  answerSearch,
  buildInput,
  instructions,
  parseDraft,
  toolsFor,
} from './agent';
import { PlatformError, type IPlatform, type IPlatformRun, type IToolResult } from './platform';
import {
  STALE_TURN_MS,
  type IDecision,
  type ITurnRecord,
  type TRemoteStore,
  type TStoredStep,
} from './store';
import { bounded, cut } from './text';

/** The pauses between the tries when the platform has too many runs at once. */
export const BUSY_PAUSES_MS = [1_000, 1_500, 1_500];
export const MAX_WAIT_SECONDS = 20;
const MAX_REPLY_CHARS = 8_000;

export interface IChatDeps {
  store: TRemoteStore;
  platform: IPlatform;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** An unguessable identifier. */
  newId(): string;
  /** Codes only: never a visitor's words, a key or the platform's own message. */
  log(event: string, detail: Record<string, unknown>): void;
  /** Tell the owner about a message the visitor chose to send. */
  notifyOwner(input: {
    agent: ITurnRecord['agent'];
    conversationId: string;
    name: string;
    contact: string;
    note: string;
  }): void;
}

/** The platform could not be asked just now; the turn is left as it was for a later read. */
export class Unavailable extends Error {}

export interface IChatAgent {
  id: string;
  name: string;
  purpose: string;
  takesMessages: boolean;
  locale: TLocale;
}

export function view(turn: ITurnRecord): ITurnView {
  return {
    id: turn.id,
    conversationId: turn.conversationId,
    status: turn.status,
    steps: turn.steps.map((entry) => entry.step),
    ...(turn.status === 'confirm' && turn.draft
      ? { draft: { name: turn.draft.name, contact: turn.draft.contact, note: turn.draft.note } }
      : {}),
    ...(turn.reply !== undefined ? { reply: turn.reply } : {}),
    ...(turn.error ? { error: turn.error } : {}),
  };
}

async function dailyLimitReached(deps: IChatDeps): Promise<boolean> {
  try {
    const usage = await deps.platform.usage();
    return (usage.capabilities[CAPABILITY]?.units ?? 0) >= usage.dailyUnitLimit;
  } catch {
    return false;
  }
}

async function quotaCode(deps: IChatDeps): Promise<TErrorCode> {
  return (await dailyLimitReached(deps)) ? 'service_daily_limit' : 'busy';
}

export type TSay = { ok: true; turn: ITurnView } | { ok: false; code: TErrorCode };

/**
 * A visitor's message: counted and opened in one step, then submitted as a run. The page names the turn, so
 * the same message again (its answer was lost) finds the same turn, counts nothing and submits the run only
 * if that never happened.
 */
export async function say(
  deps: IChatDeps,
  agent: IChatAgent,
  input: { turnId: string; text: string; conversationId?: string; tryout: boolean },
): Promise<TSay> {
  const { turnId } = input;
  const begun = await deps.store.beginTurn({
    agentId: agent.id,
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    newConversationId: deps.newId(),
    turnId,
    text: input.text,
    tryout: input.tryout,
    now: deps.now(),
  });
  if (begun.kind !== 'ok') {
    // How many agents an owner has is the owner's business: a visitor only learns this agent is full.
    const code =
      begun.kind === 'owner_daily_limit' && !input.tryout ? 'agent_daily_limit' : begun.kind;
    return { ok: false, code };
  }
  if (begun.existing && (begun.existing.submitted || begun.existing.status !== 'working')) {
    const turn = await deps.store.getTurn(turnId);
    return turn ? { ok: true, turn: view(turn) } : { ok: false, code: 'unavailable' };
  }
  const titles = (await deps.store.knowledgeFor(agent.id)).map((entry) => entry.title);
  const request = {
    input: buildInput(begun.history, input.text),
    instructions: instructions({ ...agent, titles, now: deps.now() }),
    tools: toolsFor(agent.takesMessages),
    maxModelCalls: MAX_MODEL_CALLS,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  };
  let pauses = 0;
  const giveUp = async (code: TErrorCode): Promise<TSay> => {
    await deps.store.failTurn(turnId, code, deps.now(), true);
    return { ok: false, code };
  };
  for (;;) {
    try {
      await deps.platform.putRun(turnId, { capability: CAPABILITY, request });
      break;
    } catch (error) {
      if (!(error instanceof PlatformError)) throw error;
      // The run exists already, perhaps with another minute in its words (a repeat submitted it in
      // parallel): it is this turn's own, since the id is.
      if (error.code === 'run_conflict') break;
      if (error.code === 'quota_exceeded') {
        if (await dailyLimitReached(deps)) return giveUp('service_daily_limit');
        const pause = BUSY_PAUSES_MS[pauses];
        if (pause === undefined) return giveUp('busy');
        pauses += 1;
        await deps.sleep(pause);
        continue;
      }
      deps.log('platform refusal', { code: error.code, status: error.status });
      return giveUp('unavailable');
    }
  }
  await deps.store.markSubmitted(turnId);
  const turn = await deps.store.getTurn(turnId);
  if (!turn) return { ok: false, code: 'unavailable' };
  return { ok: true, turn: view(turn) };
}

async function fetchRun(deps: IChatDeps, turn: ITurnRecord, wait: number) {
  try {
    return await deps.platform.getRun(turn.id, wait);
  } catch (error) {
    if (error instanceof PlatformError && error.code === 'not_found') {
      // A run never submitted is not lost: the page may still repeat the message, which submits it. Given
      // up on, its message is given back.
      const waiting = !turn.submitted && deps.now() - turn.createdAt < STALE_TURN_MS;
      if (!waiting) await deps.store.failTurn(turn.id, 'unavailable', deps.now(), !turn.submitted);
      return undefined;
    }
    if (error instanceof PlatformError)
      deps.log('platform refusal', { code: error.code, status: error.status });
    throw new Unavailable();
  }
}

async function reload(deps: IChatDeps, turn: ITurnRecord): Promise<ITurnRecord> {
  return (await deps.store.getTurn(turn.id)) ?? turn;
}

/** `GET /api/turns/:id`: where the turn is now, asking the platform to hold the reply for `wait` seconds. */
export async function readTurn(
  deps: IChatDeps,
  turnId: string,
  wait: number,
): Promise<ITurnView | undefined> {
  const turn = await deps.store.getTurn(turnId);
  if (!turn) return undefined;
  if (turn.status === 'done' || turn.status === 'failed') return view(turn);
  const waiting = turn.status === 'confirm';
  const run = await fetchRun(
    deps,
    turn,
    waiting ? 0 : Math.min(Math.max(wait, 0), MAX_WAIT_SECONDS),
  );
  if (!run) return view(await reload(deps, turn));
  return view(await advance(deps, turn, run, !waiting));
}

async function failureCode(deps: IChatDeps, run: IPlatformRun): Promise<TErrorCode> {
  deps.log('run ended', { status: run.status, code: run.error?.code ?? null });
  return run.error?.code === 'quota_exceeded' ? quotaCode(deps) : 'unavailable';
}

async function advance(
  deps: IChatDeps,
  turn: ITurnRecord,
  run: IPlatformRun,
  mayAct: boolean,
): Promise<ITurnRecord> {
  switch (run.status) {
    case 'succeeded': {
      const output = run.result?.output;
      const reply = typeof output === 'string' ? cut(output.trim(), MAX_REPLY_CHARS) : '';
      if (reply === '') await deps.store.failTurn(turn.id, 'unavailable', deps.now());
      else await deps.store.completeTurn(turn.id, reply, deps.now());
      break;
    }
    case 'failed':
    case 'cancelled':
      await deps.store.failTurn(turn.id, await failureCode(deps, run), deps.now());
      break;
    case 'requires_action':
      if (mayAct) return act(deps, turn, run);
      break;
    default:
      break;
  }
  return reload(deps, turn);
}

function leaveResult(callId: string, decision: IDecision): IToolResult {
  return { toolCallId: callId, output: decision.approve ? SENT_ANSWER : DECLINED_ANSWER };
}

/** Answers what a waiting run asked, or holds the turn when a message for the owner needs the visitor. */
async function act(deps: IChatDeps, turn: ITurnRecord, run: IPlatformRun): Promise<ITurnRecord> {
  const action = run.action;
  if (!action) return reload(deps, turn);
  const calls = action.request.toolCalls ?? [];
  const entries = await deps.store.knowledgeFor(turn.agentId);
  const results: IToolResult[] = [];
  const steps: TStoredStep[] = [];
  let leaveId: string | undefined;
  for (const call of calls) {
    if (call.name === SEARCH_TOOL) {
      const answered = answerSearch(call, entries);
      steps.push({
        key: `call:${call.id}`,
        step: { kind: 'search', query: answered.query, titles: answered.titles },
      });
      results.push(answered.result);
    } else if (call.name === LEAVE_TOOL && turn.agent.takesMessages) {
      if (leaveId === undefined) leaveId = call.id;
      else results.push({ toolCallId: call.id, output: ALREADY_ANSWER, isError: true });
    } else {
      results.push({ toolCallId: call.id, output: UNKNOWN_ANSWER, isError: true });
    }
  }
  const leave = calls.find((call) => call.id === leaveId);
  if (leave) {
    if (turn.decision?.callId === leave.id) {
      results.push(leaveResult(leave.id, turn.decision));
    } else {
      const draft = parseDraft(leave.arguments);
      if (!draft) {
        results.push({ toolCallId: leave.id, output: INCOMPLETE_ANSWER, isError: true });
      } else {
        await deps.store.setConfirm(turn.id, { callId: leave.id, ...draft }, steps, deps.now());
        return reload(deps, turn);
      }
    }
  }
  await deps.store.addSteps(turn.id, steps, deps.now());
  let next: IPlatformRun | undefined;
  for (let pauses = 0; next === undefined; pauses += 1) {
    try {
      next = await deps.platform.answerRun(run.id, action.id, results);
    } catch (error) {
      if (
        error instanceof PlatformError &&
        (error.code === 'run_conflict' || error.code === 'not_found')
      ) {
        // Another reader answered first, or the run ended meanwhile: read it again and go by that.
        const again = await fetchRun(deps, turn, 0);
        if (!again) return reload(deps, turn);
        next = again;
      } else if (error instanceof PlatformError && error.code === 'quota_exceeded') {
        // Only the day's end is final. Too many runs at once passes: the run still waits for its answer.
        if (await dailyLimitReached(deps)) {
          await deps.store.failTurn(turn.id, 'service_daily_limit', deps.now());
          return reload(deps, turn);
        }
        const pause = BUSY_PAUSES_MS[pauses];
        if (pause === undefined) throw new Unavailable();
        await deps.sleep(pause);
      } else {
        if (error instanceof PlatformError)
          deps.log('platform refusal', { code: error.code, status: error.status });
        throw new Unavailable();
      }
    }
  }
  return advance(deps, await reload(deps, turn), next, false);
}

export type TDecide = { ok: true; turn: ITurnView } | { ok: false; code: TErrorCode };

/** The visitor's decision on the message the agent drafted: sent as they edited it, or declined. */
export async function decide(
  deps: IChatDeps,
  turnId: string,
  body: IDecisionBody,
): Promise<TDecide> {
  const turn = await deps.store.getTurn(turnId);
  if (!turn) return { ok: false, code: 'not_found' };
  if (turn.status === 'done' || turn.status === 'failed') return { ok: true, turn: view(turn) };
  if (!turn.draft) {
    // Decided a moment ago by another request: the turn is already on its way.
    return turn.decision ? { ok: true, turn: view(turn) } : { ok: false, code: 'not_found' };
  }
  const { draft } = turn;
  // An agent taken down or unpublished meanwhile takes no more words, except in its owner's own try-out.
  if (!turn.tryout && (!turn.agent.published || turn.agent.suspended))
    return { ok: false, code: 'not_found' };
  // Read the run first: a message is sent only while the run still waits for exactly this decision. A run
  // the platform gave up on (it waits a limited time) must not leave a message behind.
  const waiting = await fetchRun(deps, turn, 0);
  if (!waiting) return { ok: true, turn: view(await reload(deps, turn)) };
  const asked = waiting.action?.request.toolCalls?.some((call) => call.id === draft.callId);
  if (waiting.status !== 'requires_action' || !asked)
    return { ok: true, turn: view(await advance(deps, turn, waiting, false)) };
  const name = bounded(body.name ?? draft.name, LIMITS.nameChars, { allowEmpty: true });
  const contact = bounded(body.contact ?? draft.contact, LIMITS.contactChars);
  const note = bounded(body.note ?? draft.note, LIMITS.noteChars, { multiline: true });
  if (body.approve && (name === undefined || !contact || !note))
    return { ok: false, code: 'invalid' };
  const decision: IDecision = body.approve
    ? {
        callId: draft.callId,
        approve: true,
        name: name ?? '',
        contact: contact ?? '',
        note: note ?? '',
      }
    : {
        callId: draft.callId,
        approve: false,
        name: draft.name,
        contact: draft.contact,
        note: draft.note,
      };
  const claim = await deps.store.claimDecision(turn.id, decision, deps.newId(), deps.now());
  if (claim.kind === 'not_waiting') {
    const now = await reload(deps, turn);
    return now.status === 'confirm'
      ? { ok: false, code: 'not_found' }
      : { ok: true, turn: view(now) };
  }
  if (claim.kind === 'claimed' && claim.notify) {
    deps.notifyOwner({
      agent: turn.agent,
      conversationId: turn.conversationId,
      name: claim.decision.name,
      contact: claim.decision.contact,
      note: claim.decision.note,
    });
  }
  return { ok: true, turn: view(await advance(deps, await reload(deps, turn), waiting, true)) };
}
