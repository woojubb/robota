import { useEffect, useState, useSyncExternalStore } from 'react';

import type { IDecisionBody, ISayBody, ITurnView } from '../../shared/contract';
import { failureOf, type TFailure } from '../api';
import { readStored, writeStored } from '../locale';

/**
 * One conversation as the page holds it, in all three places it appears: say something, follow the
 * answer until it settles, and never send the same message twice by accident.
 */
export interface ITurnPort {
  say(body: ISayBody, signal: AbortSignal): Promise<ITurnView>;
  read(turnId: string, signal: AbortSignal): Promise<ITurnView>;
  decide(turnId: string, body: IDecisionBody, signal: AbortSignal): Promise<ITurnView>;
}

export interface IExchange {
  key: number;
  text: string;
  /** The answer as last seen; absent until the server took the message. */
  turn?: ITurnView;
  /** Why this message has no answer. The text stays, so it can be sent again. */
  failure?: TFailure;
}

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
  decide(decision: IDecisionBody): void;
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
}

/** Trying the same read again can work for these; any other refusal is final. */
const TRANSIENT: ReadonlySet<TFailure> = new Set([
  'offline',
  'unavailable',
  'busy',
  'rate_limited',
]);
const READ_ATTEMPTS = 7;
const FIRST_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 10_000;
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

const isOpen = (turn: ITurnView | undefined) =>
  turn?.status === 'working' || turn?.status === 'confirm';

export function createConversation(port: ITurnPort, options: IOptions = {}): IConversation {
  const { storageKey, sleep = waitFor, now = Date.now } = options;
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
    const failure = turn.status === 'failed' ? (turn.error ?? 'unavailable') : undefined;
    update(key, { turn, failure });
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
        await sleep(Math.min(FIRST_BACKOFF_MS * 2 ** (failures - 1), MAX_BACKOFF_MS), signal);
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

  function say(exchange: IExchange) {
    void work(exchange.key, (signal) =>
      port.say({ text: exchange.text, ...(conversationId ? { conversationId } : {}) }, signal),
    );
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
      const exchange: IExchange = { key: nextKey++, text: trimmed };
      exchanges = [...exchanges, exchange];
      publish();
      say(exchange);
      return true;
    },
    retry() {
      const last = exchanges.at(-1);
      if (!last?.failure || following) return;
      const { turn } = last;
      // The server still has the answer in hand: look again, do not ask twice.
      if (turn && isOpen(turn)) {
        update(last.key, { failure: undefined });
        void work(last.key, (signal) => port.read(turn.id, signal));
        return;
      }
      update(last.key, { failure: undefined, turn: undefined });
      say(last);
    },
    decide(decision) {
      const last = exchanges.at(-1);
      if (deciding || last?.turn?.status !== 'confirm') return;
      const { signal } = controller;
      const { turn } = last;
      deciding = true;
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
      // The page went away before the server answered: whether it arrived is unknown, so ask.
      else if (!turn) update(last.key, { failure: 'offline' });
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
  return { conversation, state };
}
