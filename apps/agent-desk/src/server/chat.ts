/**
 * A turn's life: a visitor message becomes a run on the platform, the run's tool calls are answered
 * here, a message for the owner waits for the visitor's decision, and the run's end becomes the reply.
 * A turn is advanced by whoever reads it, so one whose reader went away still finishes correctly when
 * it is read later, and two readers racing end up in the same place.
 */
import {
  ANSWER_BYTES,
  PlatformError,
  bounded,
  cut,
  estimateTokens,
  fitResults,
  type IPlatform,
  type IPlatformRun,
  type IToolCall,
  type IToolResult,
} from '@robota-sdk/service-kit';

import type { IDecisionBody, ITurnView, TErrorCode, TLocale } from '../shared/contract';
import { LIMITS } from '../shared/contract';
import {
  ALREADY_ANSWER,
  CAPABILITY,
  ALREADY_READ,
  SEARCH_CHARS_PAST_SHARES,
  SEARCH_CHARS_PER_ANSWER,
  MAX_SEARCHES,
  DECLINED_ANSWER,
  INCOMPLETE_ANSWER,
  LEAVE_TOOL,
  MAX_MODEL_CALLS,
  MAX_OUTPUT_TOKENS,
  SEARCH_TOOL,
  sentAnswer,
  validContact,
  UNKNOWN_ANSWER,
  answerSearch,
  buildInput,
  correctedFields,
  instructions,
  parseDraft,
  toolsFor,
} from './agent';
import {
  STALE_TURN_MS,
  type IDecision,
  type ITurnRecord,
  type TRemoteStore,
  type TStoredStep,
} from './store';

/** The pauses between the tries when the platform has too many runs at once. */
export const BUSY_PAUSES_MS = [1_000, 1_500, 1_500];
export const MAX_WAIT_SECONDS = 20;
export const MAX_REPLY_CHARS = 20_000;

export interface IChatDeps {
  store: TRemoteStore;
  platform: IPlatform;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** An unguessable identifier. */
  newId(): string;
  /** What the platform project's day is worth in units. */
  dailyUnits?: number;
  /** Codes only: never a visitor's words, a key or the platform's own message. */
  log(event: string, detail: Record<string, unknown>): void;
  /** Tell the operator that turns fail for a cause, once a day for each (see the store). */
  notifyOperator(input: { cause: string; stops: boolean }): void;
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
  timeZone: string;
  /** The owner named the zone. */
  zoneChosen: boolean;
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
    ...(turn.cut ? { cut: true as const } : {}),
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
  input: {
    turnId: string;
    text: string;
    conversationId?: string;
    tryout: boolean;
    /** The digest of the visitor's network. */
    net?: string;
  },
): Promise<TSay> {
  const { turnId } = input;
  const titles = (await deps.store.knowledgeFor(agent.id)).map((entry) => entry.title);
  const composed = instructions({ ...agent, titles, now: deps.now() });
  const tools = toolsFor(agent.takesMessages);
  const begun = await deps.store.beginTurn({
    agentId: agent.id,
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    newConversationId: deps.newId(),
    turnId,
    text: input.text,
    tryout: input.tryout,
    ...(input.net ? { net: input.net } : {}),
    ...(deps.dailyUnits ? { dailyUnits: deps.dailyUnits } : {}),
    promptTokens: estimateTokens(JSON.stringify([composed, tools])),
    searches: titles.length > 0,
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
  const request = {
    input: buildInput(begun.history, input.text),
    instructions: composed,
    tools,
    maxModelCalls: MAX_MODEL_CALLS,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  };
  if (!(await deps.store.beginRunSubmission(turnId))) {
    const turn = await deps.store.getTurn(turnId);
    return turn ? { ok: true, turn: view(turn) } : { ok: false, code: 'unavailable' };
  }
  let pauses = 0;
  const giveUp = async (code: TErrorCode): Promise<TSay> => {
    // The run never started: it cost nothing, so the message is always given back.
    await deps.store.failTurn(turnId, code, deps.now(), 'always');
    return { ok: false, code };
  };
  try {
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
  } finally {
    await deps.store.finishRunSubmission(turnId, deps.now());
  }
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
      if (!waiting) {
        // A run that is lost keeps what the turn held back when it began.
        await deps.store.recordUnits(turn.id, undefined);
        await deps.store.failTurn(turn.id, 'unavailable', deps.now(), 'always');
      }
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

/**
 * What the visitor reads of a finished run. The run's output holds every text it wrote, also those
 * beside its tool calls; the steps tell them apart. When the visitor declined the card, what was
 * written beside it ("I am sending this on") is false and is left out; a text repeated word for word
 * is said once. Without steps the output is all there is.
 */
function answerOf(run: IPlatformRun, declined: boolean): string {
  const output = run.result?.output;
  const whole = typeof output === 'string' ? output.trim() : '';
  if (!Array.isArray(run.steps)) return whole;
  const steps = run.steps as { type?: unknown; text?: unknown; name?: unknown }[];
  const texts: string[] = [];
  steps.forEach((step, at) => {
    if (step.type !== 'message' || typeof step.text !== 'string') return;
    const text = step.text.trim();
    if (text === '' || texts.includes(text)) return;
    if (declined) {
      // Beside the card: calls follow in the same turn of the model, before its next text.
      for (let next = at + 1; next < steps.length && steps[next]?.type !== 'message'; next += 1)
        if (steps[next]?.type === 'tool_call' && steps[next]?.name === LEAVE_TOOL) return;
    }
    texts.push(text);
  });
  return texts.join('\n\n');
}

/** The failures that stop everyone, not one turn: the budget is spent or the provider refuses the key. */
const PAUSING = /\/model-(billing|authentication|unavailable)$/u;

/**
 * Ends a turn the visitor did not cause: its message is given back, and the operator is told when the
 * cause is new today or keeps coming. Only a visitor's own asking (the agent running out of steps) keeps
 * its count.
 */
async function failWithoutFault(
  deps: IChatDeps,
  turn: ITurnRecord,
  code: TErrorCode,
  cause: string,
  stops: boolean,
  refund: boolean | 'always' = true,
): Promise<void> {
  // A turn another reader ended already is not a new failure: it is told of once.
  if (!(await deps.store.failTurn(turn.id, code, deps.now(), refund))) return;
  const noted = await deps.store.noteFailure(cause, stops, deps.now());
  if (noted.tell) deps.notifyOperator({ cause, stops });
}

async function failRun(deps: IChatDeps, turn: ITurnRecord, run: IPlatformRun): Promise<void> {
  const reason = run.error?.reason ?? '';
  deps.log('run ended', { status: run.status, code: run.error?.code ?? null, reason });
  // The day's allowance of the whole service (or of what is left of it for a run) is used up: a visitor is
  // told so, the message is given back, and it is no fault for the operator to hear of.
  if (/\/unit-limit$/u.test(reason)) {
    await deps.store.failTurn(turn.id, 'service_daily_limit', deps.now(), 'always');
    return;
  }
  // A card the visitor left to lapse, or a run they or the owner cancelled, is nobody's failure and is
  // not given back.
  if (run.status === 'cancelled' || run.error?.code === 'expired') {
    await deps.store.failTurn(turn.id, 'unavailable', deps.now(), false);
    return;
  }
  if (PAUSING.test(reason)) return failWithoutFault(deps, turn, 'paused', reason, true, 'always');
  if (run.error?.code === 'quota_exceeded')
    return failWithoutFault(deps, turn, await quotaCode(deps), 'quota', false, 'always');
  if (/\/model-call-limit$/u.test(reason))
    return void (await deps.store.failTurn(turn.id, 'unavailable', deps.now()));
  return failWithoutFault(deps, turn, 'unavailable', reason || run.error?.code || 'run', false);
}

async function advance(
  deps: IChatDeps,
  turn: ITurnRecord,
  run: IPlatformRun,
  mayAct: boolean,
): Promise<ITurnRecord> {
  if (['succeeded', 'failed', 'cancelled'].includes(run.status)) {
    const used = run.usage?.units;
    // What the platform reports replaces what the turn held back; with no report the hold stands.
    await deps.store.recordUnits(
      turn.id,
      typeof used === 'number' && Number.isFinite(used) && used >= 0 ? used : undefined,
      deps.now(),
    );
  }
  switch (run.status) {
    case 'succeeded': {
      const whole = answerOf(run, turn.decision?.approve === false);
      const reply = cut(whole, MAX_REPLY_CHARS);
      // An answer the desk shortens is marked cut, as one the model cut is.
      const shortened = reply.length < whole.length;
      // An empty answer is told of, but it is not given back: nothing stops asking for one.
      if (reply === '')
        await failWithoutFault(deps, turn, 'unavailable', 'empty-answer', false, false);
      else
        await deps.store.completeTurn(
          turn.id,
          reply,
          deps.now(),
          run.result?.cut === true || shortened,
        );
      break;
    }
    case 'failed':
    case 'cancelled':
      await failRun(deps, turn, run);
      break;
    case 'requires_action':
      if (mayAct) return act(deps, turn, run);
      break;
    default:
      break;
  }
  return reload(deps, turn);
}

function leaveResult(call: IToolCall, decision: IDecision): IToolResult {
  const { name, contact, note } = decision;
  return {
    toolCallId: call.id,
    // The card showed what `parseDraft` made of the call; what differs from that, the visitor changed.
    output: decision.approve
      ? sentAnswer({ name, contact, note }, parseDraft(call.arguments))
      : DECLINED_ANSWER,
  };
}

/** Answers what a waiting run asked, or holds the turn when a message for the owner needs the visitor. */
async function act(
  deps: IChatDeps,
  turn: ITurnRecord,
  run: IPlatformRun,
  anew = false,
): Promise<ITurnRecord> {
  const action = run.action;
  if (!action) return reload(deps, turn);
  const calls = action.request.toolCalls ?? [];
  const entries = await deps.store.knowledgeFor(turn.agentId);
  const results: IToolResult[] = [];
  const steps: TStoredStep[] = [];
  let leaveId: string | undefined;
  // Searches cost the turn: what it did before this action counts, but a call seen again does not.
  const earlier = turn.steps.filter(
    (entry) =>
      entry.step.kind === 'search' && !calls.some((call) => entry.key === `call:${call.id}`),
  );
  let searched = earlier.length;
  // Every admitted turn has its first search (all the calls of its first step that searches), a smaller
  // one past a share, until the turns let in together are far past it. What the visitor decided is carried
  // out, and a first card is always shown.
  const reading = await deps.store.decideReading(
    turn.id,
    action.id,
    deps.dailyUnits,
    earlier.length > 0,
    deps.now(),
  );
  const card =
    turn.agent.takesMessages &&
    calls.some(
      (call) =>
        call.name === LEAVE_TOOL &&
        (turn.decision
          ? turn.decision.callId === call.id
          : parseDraft(call.arguments) !== undefined),
    );
  if ((reading === 'visitor_daily_limit' || reading === 'owner_daily_limit') && !card) {
    // The run is left without its answer: it makes no further call, and the platform lets it lapse.
    const code = reading === 'owner_daily_limit' && !turn.tryout ? 'agent_daily_limit' : reading;
    await deps.store.failTurn(turn.id, code, deps.now(), 'unused', true);
    return reload(deps, turn);
  }
  // What the answer has read so far, over all its searches.
  let read = earlier.reduce((sum, entry) => sum + (entry.chars ?? 0), 0);
  // A knowledge read whole is given once in a turn: later searches are told it is already there.
  let readWhole = earlier.some((entry) => entry.step.kind === 'search' && entry.step.all === true);
  const room =
    reading === 'all'
      ? SEARCH_CHARS_PER_ANSWER - read
      : reading === 'less'
        ? SEARCH_CHARS_PAST_SHARES
        : 0;
  // Searches asked for at once share what is left of the answer's room evenly: what one does not need
  // goes to the others. Each is first sized as if it had all the room.
  const wanted: { id: string; chars: number }[] = [];
  {
    let tried = searched;
    let whole = readWhole;
    for (const call of calls) {
      if (call.name !== SEARCH_TOOL) continue;
      const allowed = whole || tried < MAX_SEARCHES;
      const sized = answerSearch(call, entries, allowed, whole, Number.POSITIVE_INFINITY);
      if (allowed && sized.all) whole = true;
      if (allowed) tried += 1;
      wanted.push({ id: call.id, chars: sized.chars });
    }
  }
  const shares = new Map<string, number>();
  {
    let left = room;
    const ordered = [...wanted].sort((x, y) => x.chars - y.chars);
    ordered.forEach((entry, at) => {
      const share = Math.max(0, Math.floor(left / (ordered.length - at)));
      const given = Math.min(entry.chars, share);
      shares.set(entry.id, entry.chars <= share ? Math.max(entry.chars, 0) : share);
      left -= given;
    });
  }
  for (const call of calls) {
    if (call.name === SEARCH_TOOL) {
      // Once the whole knowledge was given, a search only gets the short line, which costs nothing.
      const allowed = readWhole || searched < MAX_SEARCHES;
      const answered = answerSearch(call, entries, allowed, readWhole, shares.get(call.id) ?? room);
      read += answered.chars;
      if (allowed && answered.all) readWhole = true;
      if (allowed) {
        searched += 1;
        steps.push({
          chars: answered.chars,
          key: `call:${call.id}`,
          step: {
            kind: 'search',
            query: answered.query,
            titles: answered.titles,
            ...(answered.all ? { all: true as const } : {}),
          },
        });
      }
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
      results.push(leaveResult(leave, turn.decision));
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
  // The next model call reads what is handed over, with everything before: that counts as it goes.
  const handed = results
    .filter((result) => result.output !== ALREADY_READ)
    .reduce((sum, result) => sum + estimateTokens(result.output), 0);
  if (handed > 0) {
    const passages =
      reading === 'all' || reading === 'less'
        ? { dailyUnits: deps.dailyUnits, searched: earlier.length > 0 }
        : undefined;
    // Decided anew when the far end of a share was passed meanwhile: this time it is no longer passages.
    if (!(await deps.store.handOver(turn.id, handed, action.id, deps.now(), passages)))
      return act(deps, turn, run, true);
  }
  await deps.store.addSteps(turn.id, steps, deps.now(), anew);
  let next: IPlatformRun | undefined;
  for (let pauses = 0; next === undefined; pauses += 1) {
    try {
      // Another reader may have answered first, or the run have ended: then this is the run as it is now.
      if (!(await deps.store.runIsLive(run.id))) return turn;
      next = await deps.platform.answerRun(run.id, action.id, fitResults(results, ANSWER_BYTES));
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
          await deps.store.failTurn(turn.id, 'service_daily_limit', deps.now(), 'always');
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
  if (body.approve && (name === undefined || !contact || !note || !validContact(contact)))
    return { ok: false, code: 'invalid' };
  const decision: IDecision = body.approve
    ? {
        callId: draft.callId,
        approve: true,
        corrected: correctedFields(draft, {
          name: name ?? '',
          contact: contact ?? '',
          note: note ?? '',
        }),
        name: name ?? '',
        contact: contact ?? '',
        note: note ?? '',
      }
    : // A message not sent is not kept: nothing of the draft stays with the turn.
      { callId: draft.callId, approve: false, name: '', contact: '', note: '' };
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

/**
 * Settles the turns nobody reads: those handed to the platform whose end was never asked for are read
 * now, so what they used is counted and the owner's view is complete.
 */
export async function settleOpen(
  deps: IChatDeps,
  olderThanMs = 120_000,
  limit = 10,
): Promise<void> {
  const open = await deps.store.openTurns(deps.now(), olderThanMs, limit);
  for (const id of open) {
    try {
      await readTurn(deps, id, 0);
    } catch {
      // The platform could not be asked just now: the next request tries again.
    }
  }
}
