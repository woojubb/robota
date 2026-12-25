import { CallError, pauseAfter, sleep } from '@robota-sdk/service-kit/web';
import { useEffect, useState, useSyncExternalStore } from 'react';

import type { IDecisionBody, ISayBody, ITurnView } from '../../shared/contract';
import { failureOf, type TFailure } from '../api';
import { readStored, writeStored } from '../locale';

/**
 * One conversation as the page holds it, in all three places it appears: say something, follow the
 * answer until it settles, and never send the same message twice by accident. The page names each turn
 * before it sends it, so a message whose answer was lost is repeated under the same name and counts once.
 */
export interface ITurnPort {
  say(body: ISayBody, signal: AbortSignal): Promise<ITurnView>;
  read(turnId: string, signal: AbortSignal): Promise<ITurnView>;
  decide(turnId: string, body: IDecisionBody, signal: AbortSignal): Promise<ITurnView>;
}

export type TDraft = NonNullable<ITurnView['draft']>;

export interface IExchange {
  key: number;
  /**
   * The page's own name for the turn. Until the server has answered for that very turn nobody knows
   * whether it took the message, so every other try carries the same name; a refusal along the way says
   * nothing about it.
   */
  turnId: string;
  text: string;
  /** The answer as last seen; absent until the server took the message. */
  turn?: ITurnView;
  /** Why this message has no answer. The text stays, so it can be sent again. */
  failure?: TFailure;
  /** When it failed: a limit of that day is over on the next. */
  failedAt?: number;
  /** An answer about this turn got lost, so the server may have taken the message without us knowing. */
  unsure?: boolean;
  /** Not sent yet: what became of the message before it has to be known first. */
  waiting?: boolean;
  /** The drafted message as the visitor has it now. */
  written?: TDraft;
  /**
   * How a drafted message ended without a word from the server about it: it waited too long to be sent,
   * or the visitor turned it down after that.
   */
  ending?: 'lapsed' | 'declined';
}

const wordsAboutMessages = (turn: ITurnView) =>
  turn.steps.filter((step) => step.kind === 'message').length;
/** The message for the owner has reached them, whatever became of the answer after it. */
export const wasSent = (turn: ITurnView | undefined) =>
  turn?.steps.some((step) => step.kind === 'message' && step.sent) ?? false;
/** The server still has the answer in hand. */
export const isOpen = (turn: ITurnView | undefined) =>
  turn?.status === 'working' || turn?.status === 'confirm';
/** Whether trying the last message once more makes sense; one that went out is never offered again. */
export const canRetry = ({ turn, failure, ending }: IExchange) =>
  failure !== undefined && !ending && (isOpen(turn) || !wasSent(turn));

/**
 * Nothing more can come of this message by itself. An unsettled one may still be in the server's hands,
 * which takes only one message of a conversation at a time.
 */
const isSettled = ({ turn, failure, unsure }: IExchange) => {
  if (turn && !isOpen(turn)) return true;
  if (!failure || unsure) return false;
  return !turn || !TRANSIENT.has(failure);
};

export interface IConversationState {
  conversationId?: string;
  exchanges: readonly IExchange[];
  /** The one being worked on: the last, or the one that others wait for. */
  current?: IExchange;
  /**
   * `idle`: takes another message, or another try of the current one. It is `working` as long as a message
   * is still to go out by itself. `confirm`: the visitor decides about a drafted message.
   */
  phase: 'idle' | 'working' | 'confirm';
  /** The decision is on its way. */
  deciding: boolean;
  /** Why the decision did not arrive; the card stays, so it can be made again. */
  decisionFailure?: TFailure;
}

export interface IConversation {
  getState(): IConversationState;
  subscribe(listener: () => void): () => void;
  /** Returns whether the message was taken: only while `idle`, and not a blank one. */
  send(text: string): boolean;
  retry(): void;
  /** Keeps what the visitor changes in a drafted message. */
  edit(draft: TDraft): void;
  decide(decision: IDecisionBody): void;
  /** Asks once whether a drafted message can still be sent. */
  check(): void;
  startOver(): void;
  /** Follows an open answer again, for a page that comes back. */
  resume(): void;
  /** Stops every request; the state stays. */
  pause(): void;
}

interface IOptions {
  /** Keeps the conversation in this browser tab under this key. */
  storageKey?: string;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  newTurnId?: () => string;
}

/** Trying the same read again can work for these; any other refusal is final. */
const TRANSIENT: ReadonlySet<TFailure> = new Set([
  'offline',
  'unavailable',
  'busy',
  'rate_limited',
]);
const READ_ATTEMPTS = 7;
/** How often a message is sent by itself before the visitor is asked. */
const SAY_ATTEMPTS = 4;
/** Somebody looks at the page and waits. */
const LONGEST_PAUSE_MS = 10_000;
const TURN_ID_BYTES = 16;
/** How often an open card asks whether it still can be sent. */
const CARD_CHECK_MS = 60_000;
/** The least time between two reads that bring nothing new, should the server not hold them open. */
const IDLE_READ_MS = 1_000;

interface IStored {
  conversationId?: string;
  exchanges: Omit<IExchange, 'key'>[];
}

function restore(storageKey: string | undefined): IStored {
  const empty: IStored = { exchanges: [] };
  if (!storageKey) return empty;
  try {
    const stored = JSON.parse(readStored('session', storageKey) ?? 'null') as IStored | null;
    return Array.isArray(stored?.exchanges) ? stored : empty;
  } catch {
    return empty;
  }
}

/** Whoever knows a turn's id can read it, so it is as hard to guess as a key. */
export function randomTurnId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(TURN_ID_BYTES));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
}

export function createConversation(port: ITurnPort, options: IOptions = {}): IConversation {
  const { storageKey, now = Date.now, newTurnId = randomTurnId } = options;
  const rest = async (ms: number, signal: AbortSignal) => {
    await (options.sleep ?? sleep)(ms, signal);
    signal.throwIfAborted();
  };
  const listeners = new Set<() => void>();
  const stored = restore(storageKey);
  let nextKey = 0;
  let conversationId = stored.conversationId;
  let exchanges: readonly IExchange[] = stored.exchanges.map((exchange) => ({
    ...exchange,
    key: nextKey++,
  }));
  let deciding = false;
  let decisionFailure: TFailure | undefined;
  /** The visitor's last word on the drafted message was not to send it. */
  let declined = false;
  /** The time of life a check is on its way for. */
  let checking: AbortSignal | undefined;
  let controller = new AbortController();
  /** The current message has a request loop of its own running. */
  let following = false;
  let state = snapshot();

  function current(): IExchange | undefined {
    const waiting = exchanges.findIndex((entry) => entry.waiting);
    return waiting > 0 ? exchanges[waiting - 1] : exchanges.at(-1);
  }

  function snapshot(): IConversationState {
    const at = current();
    let phase: IConversationState['phase'] = 'idle';
    if (at && !at.failure) {
      if (at.turn?.status === 'confirm' && !deciding) phase = 'confirm';
      else if (!at.turn || isOpen(at.turn)) phase = 'working';
    }
    // The one that waited for it goes out next.
    if (at && at !== exchanges.at(-1) && isSettled(at)) phase = 'working';
    if (deciding) phase = 'confirm';
    return { conversationId, exchanges, current: at, phase, deciding, decisionFailure };
  }

  function publish() {
    state = snapshot();
    if (storageKey) {
      const kept: IStored = {
        conversationId,
        exchanges: exchanges.map(({ key: _, ...exchange }) => exchange),
      };
      writeStored('session', storageKey, exchanges.length > 0 ? JSON.stringify(kept) : null);
    }
    for (const listener of listeners) listener();
  }

  function update(key: number, change: Partial<IExchange>) {
    const failed = change.failure && { failedAt: now() };
    exchanges = exchanges.map((entry) =>
      entry.key === key ? { ...entry, ...change, ...failed } : entry,
    );
    publish();
  }

  function take(key: number, turn: ITurnView) {
    conversationId = turn.conversationId;
    const exchange = exchanges.find((entry) => entry.key === key);
    const failure = turn.status === 'failed' ? (turn.error ?? 'unavailable') : undefined;
    const waited = exchange?.turn?.status === 'confirm' ? exchange.turn : undefined;
    // A card that ends with nothing said about its message was never sent: nobody decided in time.
    const unsaid = waited && wordsAboutMessages(waited) === wordsAboutMessages(turn);
    const ending = failure && unsaid ? (declined ? 'declined' : 'lapsed') : undefined;
    // From here on the draft is the visitor's: the server drops its copy when the card ends.
    const written = turn.status === 'confirm' && !waited ? turn.draft : exchange?.written;
    // Before anybody is told: whoever sees it `idle` can go on at once, with a loop of its own.
    following = turn.status === 'working';
    update(key, { turn, failure, ending, written, unsure: undefined });
  }

  /** Reads the turn until it needs nothing more from the server. */
  async function follow(key: number, first: ITurnView, signal: AbortSignal) {
    let turn = first;
    let failures = 0;
    while (turn.status === 'working') {
      const asked = now();
      let next: ITurnView;
      try {
        next = await port.read(turn.id, signal);
        failures = 0;
      } catch (error) {
        if (signal.aborted || !TRANSIENT.has(failureOf(error)) || ++failures >= READ_ATTEMPTS)
          throw error;
        await rest(pauseAfter(failures, LONGEST_PAUSE_MS), signal);
        continue;
      }
      if (signal.aborted) return;
      const changed = JSON.stringify(next) !== JSON.stringify(turn);
      if (changed) take(key, next);
      turn = next;
      if (!changed && now() - asked < IDLE_READ_MS) await rest(IDLE_READ_MS, signal);
    }
  }

  /** One loop at a time works on the current message; whatever ends it leaves a state to go on from. */
  async function work(key: number, start: (signal: AbortSignal) => Promise<ITurnView>) {
    const { signal } = controller;
    following = true;
    try {
      const turn = await start(signal);
      if (signal.aborted) return;
      take(key, turn);
      await follow(key, turn, signal);
    } catch (error) {
      if (signal.aborted) return;
      following = false;
      update(key, { failure: failureOf(error) });
    }
    if (!signal.aborted) goOn();
  }

  /** Sends what waited for a message, once it is known what became of that one. */
  function goOn() {
    const at = exchanges.findIndex((entry) => entry.waiting);
    const next = exchanges[at];
    const before = exchanges[at - 1];
    if (!next || following || deciding || (before && !isSettled(before))) return;
    update(next.key, { waiting: undefined });
    say(next);
  }

  /** Sends a message, and again under the same name while its answer gets lost on the way. */
  async function deliver(
    key: number,
    turnId: string,
    text: string,
    signal: AbortSignal,
  ): Promise<ITurnView> {
    const body: ISayBody = { turnId, text, ...(conversationId ? { conversationId } : {}) };
    for (let failures = 1; ; failures += 1) {
      try {
        return await port.say(body, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        const lost = error instanceof CallError && error.lost;
        // Too many requests is said before anybody looks at the message, so it leaves open what any
        // earlier try became. Every other refusal is about this very turn: it was not taken.
        if (lost) update(key, { unsure: true });
        else if (failureOf(error) !== 'rate_limited') update(key, { unsure: undefined });
        if (!lost || failures >= SAY_ATTEMPTS) throw error;
        await rest(pauseAfter(failures, LONGEST_PAUSE_MS), signal);
      }
    }
  }

  /** `asked`: the visitor wants another try of a message nobody has answered for yet. */
  function say({ key, turnId, text }: IExchange, asked = false) {
    void work(key, async (signal) => {
      const turn = await deliver(key, turnId, text, signal);
      signal.throwIfAborted();
      if (!asked || turn.status !== 'failed' || wasSent(turn)) return turn;
      // That try had failed long ago and only its answer was missing, so the one asked for is a new one.
      conversationId = turn.conversationId;
      const next = newTurnId();
      update(key, { turnId: next, unsure: undefined });
      return deliver(key, next, text, signal);
    });
  }

  /** Finds out what became of a message whose answer is missing. `asked` as for `say`. */
  function settle(exchange: IExchange, asked: boolean) {
    const { key, turn } = exchange;
    update(key, { failure: undefined });
    // Look again, do not ask twice.
    if (turn) void work(key, (signal) => port.read(turn.id, signal));
    else say(exchange, asked);
  }

  function check() {
    const at = current();
    const turn = at?.turn;
    const { signal } = controller;
    if (!turn || state.phase !== 'confirm' || deciding || following || checking === signal) return;
    checking = signal;
    const done = () => {
      if (checking === signal) checking = undefined;
    };
    port.read(turn.id, signal).then((next) => {
      done();
      // The visitor may have decided meanwhile, and then that answer counts, also while it is taken in.
      if (signal.aborted || deciding || following || current()?.turn !== turn) return;
      if (JSON.stringify(next) === JSON.stringify(turn)) return;
      declined = false;
      void work(at.key, () => Promise.resolve(next));
      // Without an answer the next look, or the decision itself, finds out.
    }, done);
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send(text) {
      const trimmed = text.trim();
      if (!trimmed || state.phase !== 'idle') return false;
      const before = current();
      const exchange: IExchange = { key: nextKey++, turnId: newTurnId(), text: trimmed };
      // The answer to the message before got lost: what became of it comes first, or the server, which
      // may still be answering that one, would refuse this one.
      const open = before && !isSettled(before) ? before : undefined;
      exchanges = [...exchanges, open ? { ...exchange, waiting: true } : exchange];
      // Told in one step: in between it would look as if nothing were under way.
      if (open) settle(open, false);
      else {
        publish();
        say(exchange);
      }
      return true;
    },
    retry() {
      const at = current();
      if (!at || !canRetry(at) || state.phase !== 'idle') return;
      if (!at.turn || isOpen(at.turn)) {
        settle(at, true);
        return;
      }
      // The server has answered that this turn failed, so another try is another turn.
      const turnId = newTurnId();
      update(at.key, { turnId, failure: undefined, turn: undefined });
      say({ ...at, turnId });
    },
    edit(draft) {
      const at = current();
      if (at?.turn?.status === 'confirm' && !deciding) update(at.key, { written: draft });
    },
    decide(decision) {
      const at = current();
      if (deciding || at?.turn?.status !== 'confirm') return;
      const { signal } = controller;
      const { turn } = at;
      deciding = true;
      declined = !decision.approve;
      decisionFailure = undefined;
      publish();
      port.decide(turn.id, decision, signal).then(
        (next) => {
          if (signal.aborted) return;
          deciding = false;
          void work(at.key, () => Promise.resolve(next));
        },
        (error: unknown) => {
          if (signal.aborted) return;
          deciding = false;
          const failure = failureOf(error);
          if (TRANSIENT.has(failure) || failure === 'invalid') {
            decisionFailure = failure;
            publish();
          } else update(at.key, { failure });
          if (!signal.aborted) goOn();
        },
      );
    },
    check,
    startOver() {
      controller.abort();
      controller = new AbortController();
      following = false;
      deciding = false;
      decisionFailure = undefined;
      conversationId = undefined;
      exchanges = [];
      publish();
    },
    resume() {
      if (controller.signal.aborted) controller = new AbortController();
      if (following) return;
      const at = current();
      if (at && isSettled(at)) goOn();
      if (!at || at.failure || isSettled(at)) return;
      const { turn } = at;
      if (turn?.status === 'working') void work(at.key, () => Promise.resolve(turn));
      else if (turn?.status === 'confirm') check();
      // The page went away before the server answered. The same turn again finds out what became of it.
      else if (!turn) say(at);
    },
    pause() {
      controller.abort();
      following = false;
      deciding = false;
    },
  };
}

/** A conversation for as long as the component lives; give the component a `key` to start another. */
export function useConversation(
  createPort: () => ITurnPort,
  storageKey?: string,
): { conversation: IConversation; state: IConversationState } {
  const [conversation] = useState(() => createConversation(createPort(), { storageKey }));
  const state = useSyncExternalStore(conversation.subscribe, conversation.getState);
  useEffect(() => {
    conversation.resume();
    return () => conversation.pause();
  }, [conversation]);
  // A card is open only for a while. It should say so itself, not when the visitor presses send.
  const waiting = state.phase === 'confirm' && !state.deciding;
  useEffect(() => {
    if (!waiting) return;
    const look = () => {
      if (!document.hidden) conversation.check();
    };
    const timer = setInterval(look, CARD_CHECK_MS);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [conversation, waiting]);
  return { conversation, state };
}
