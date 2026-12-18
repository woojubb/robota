import { useEffect, useState, useSyncExternalStore } from 'react';

import type { IDecisionBody, ISayBody, ITurnView } from '../../shared/contract';
import { ApiError, failureOf, type TFailure } from '../api';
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

export interface IConversationState {
  conversationId?: string;
  exchanges: readonly IExchange[];
  /** `confirm`: the visitor decides about a drafted message. */
  phase: 'idle' | 'working' | 'confirm';
  /** The decision is on its way. */
  deciding: boolean;
  /** Why the decision did not arrive; the card stays, so it can be made again. */
  decisionFailure?: TFailure;
}

export interface IConversation {
  getState(): IConversationState;
  subscribe(listener: () => void): () => void;
  /** Returns whether the message was taken: not while another one is open, and not a blank one. */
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
const FIRST_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 10_000;
const TURN_ID_BYTES = 16;
/** How often an open card asks whether it still can be sent. */
const CARD_CHECK_MS = 60_000;
/** The least time between two reads that bring nothing new, should the server not hold them open. */
const IDLE_READ_MS = 1_000;

function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason as Error);
    const timer = setTimeout(done, ms);
    function done() {
      signal.removeEventListener('abort', stop);
      resolve();
    }
    function stop() {
      clearTimeout(timer);
      reject(signal.reason as Error);
    }
    signal.addEventListener('abort', stop, { once: true });
  });
}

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

const backoff = (failures: number) =>
  Math.min(FIRST_BACKOFF_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);

export function createConversation(port: ITurnPort, options: IOptions = {}): IConversation {
  const { storageKey, sleep = waitFor, now = Date.now, newTurnId = randomTurnId } = options;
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
  /** The last message has a request loop of its own running. */
  let following = false;
  let state = snapshot();

  function snapshot(): IConversationState {
    const last = exchanges.at(-1);
    let phase: IConversationState['phase'] = 'idle';
    if (last && !last.failure) {
      if (last.turn?.status === 'confirm' && !deciding) phase = 'confirm';
      else if (!last.turn || isOpen(last.turn)) phase = 'working';
    }
    if (deciding) phase = 'confirm';
    return { conversationId, exchanges, phase, deciding, decisionFailure };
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
    exchanges = exchanges.map((entry) => (entry.key === key ? { ...entry, ...change } : entry));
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
    update(key, { turn, failure, ending, written });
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
        await sleep(backoff(failures), signal);
        continue;
      }
      if (signal.aborted) return;
      const changed = JSON.stringify(next) !== JSON.stringify(turn);
      if (changed) take(key, next);
      turn = next;
      if (!changed && now() - asked < IDLE_READ_MS) await sleep(IDLE_READ_MS, signal);
    }
  }

  /** One loop at a time works on the last message; whatever ends it leaves a state to go on from. */
  async function work(key: number, start: (signal: AbortSignal) => Promise<ITurnView>) {
    const { signal } = controller;
    following = true;
    try {
      const turn = await start(signal);
      if (signal.aborted) return;
      take(key, turn);
      await follow(key, turn, signal);
    } catch (error) {
      if (!signal.aborted) update(key, { failure: failureOf(error) });
    } finally {
      if (!signal.aborted) following = false;
    }
  }

  /** Sends a message, and again under the same name while its answer gets lost on the way. */
  async function deliver(turnId: string, text: string, signal: AbortSignal): Promise<ITurnView> {
    const body: ISayBody = { turnId, text, ...(conversationId ? { conversationId } : {}) };
    for (let failures = 1; ; failures += 1) {
      try {
        return await port.say(body, signal);
      } catch (error) {
        const lost = error instanceof ApiError && error.lost;
        if (signal.aborted || !lost || failures >= SAY_ATTEMPTS) throw error;
        await sleep(backoff(failures), signal);
      }
    }
  }

  /** `asked`: the visitor wants another try of a message nobody has answered for yet. */
  function say({ key, turnId, text }: IExchange, asked = false) {
    void work(key, async (signal) => {
      const turn = await deliver(turnId, text, signal);
      signal.throwIfAborted();
      if (!asked || turn.status !== 'failed' || wasSent(turn)) return turn;
      // That try had failed long ago and only its answer was missing, so the one asked for is a new one.
      conversationId = turn.conversationId;
      const next = newTurnId();
      update(key, { turnId: next });
      return deliver(next, text, signal);
    });
  }

  function check() {
    const last = exchanges.at(-1);
    const turn = last?.turn;
    const { signal } = controller;
    if (!turn || turn.status !== 'confirm' || deciding || following || checking === signal) return;
    checking = signal;
    const done = () => {
      if (checking === signal) checking = undefined;
    };
    port.read(turn.id, signal).then((next) => {
      done();
      // The visitor may have decided meanwhile, and then that answer counts, also while it is taken in.
      if (signal.aborted || deciding || following || exchanges.at(-1)?.turn !== turn) return;
      if (JSON.stringify(next) === JSON.stringify(turn)) return;
      declined = false;
      void work(last.key, () => Promise.resolve(next));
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
      if (!trimmed || following || state.phase !== 'idle') return false;
      const exchange: IExchange = { key: nextKey++, turnId: newTurnId(), text: trimmed };
      exchanges = [...exchanges, exchange];
      publish();
      say(exchange);
      return true;
    },
    retry() {
      const last = exchanges.at(-1);
      if (!last || !canRetry(last) || following) return;
      const { turn } = last;
      // Look again, do not ask twice.
      if (turn && isOpen(turn)) {
        update(last.key, { failure: undefined });
        void work(last.key, (signal) => port.read(turn.id, signal));
        return;
      }
      if (!turn) {
        update(last.key, { failure: undefined });
        say(last, true);
        return;
      }
      // The server has answered that this turn failed, so another try is another turn.
      const turnId = newTurnId();
      update(last.key, { turnId, failure: undefined, turn: undefined });
      say({ ...last, turnId });
    },
    edit(draft) {
      const last = exchanges.at(-1);
      if (last?.turn?.status === 'confirm' && !deciding) update(last.key, { written: draft });
    },
    decide(decision) {
      const last = exchanges.at(-1);
      if (deciding || last?.turn?.status !== 'confirm') return;
      const { signal } = controller;
      const { turn } = last;
      deciding = true;
      declined = !decision.approve;
      decisionFailure = undefined;
      publish();
      port.decide(turn.id, decision, signal).then(
        (next) => {
          if (signal.aborted) return;
          deciding = false;
          void work(last.key, () => Promise.resolve(next));
        },
        (error: unknown) => {
          if (signal.aborted) return;
          deciding = false;
          const failure = failureOf(error);
          if (TRANSIENT.has(failure) || failure === 'invalid') {
            decisionFailure = failure;
            publish();
          } else update(last.key, { failure });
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
      const last = exchanges.at(-1);
      if (!last || last.failure) return;
      const { turn } = last;
      if (turn?.status === 'working') void work(last.key, () => Promise.resolve(turn));
      else if (turn?.status === 'confirm') check();
      // The page went away before the server answered. The same turn again finds out what became of it.
      else if (!turn) say(last);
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
