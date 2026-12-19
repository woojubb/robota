/**
 * Words between the box and the conversation. Each message has its id from the page, so that sending it
 * again after a lost answer is the same message. Words that waited long are not sent by themselves:
 * "in an hour" means something else by then.
 */
import type { ISayInput, TErrorCode } from '../../shared/contract';
import { CallError } from './client';
import type { IKeeper } from './kept';
import { pauseAfter, sleep } from './pausing';

const OLD_AFTER_MS = 10 * 60_000;

export interface IUnsent extends ISayInput {
  /** `held`: waits for the person. `sent`: the conversation will show it in a moment. */
  state: 'sending' | 'held' | 'sent';
  why?: TErrorCode | 'old';
  /** The last attempt did not get through. */
  stuck?: true;
  /** The change it became. */
  rev?: number;
}

interface IOutboxDeps {
  kept: IKeeper;
  say(words: ISayInput): Promise<{ rev: number }>;
  changed(): void;
  sent(): void;
  signedOut(): void;
}

/** These pass by themselves; every other refusal is for the person to decide about. */
const PASSING = new Set<unknown>(['offline', 'unavailable', 'rate_limited']);

export interface IOutbox {
  words(): readonly IUnsent[];
  begin(): void;
  stop(): void;
  wake(): void;
  add(text: string): void;
  sendNow(id: string): void;
  discard(id: string): void;
  /** The conversation was read up to `rev` and holds these messages. */
  arrived(rev: number, ids: ReadonlySet<string>): void;
}

export function createOutbox(deps: IOutboxDeps): IOutbox {
  let words: readonly IUnsent[] = deps.kept
    .read()
    .words.map((one) => ({ ...one, state: 'sending' }));
  let stopped = true;
  let running = false;
  let failures = 0;
  let round = new AbortController();

  const set = (next: readonly IUnsent[]) => {
    words = next;
    deps.changed();
  };
  const change = (id: string, how: Partial<IUnsent>) =>
    set(words.map((one) => (one.id === id ? { ...one, ...how } : one)));
  const forget = (id: string) =>
    deps.kept.change((kept) => ({ ...kept, words: kept.words.filter((one) => one.id !== id) }));
  const isOld = ({ at }: ISayInput) => Date.now() - Date.parse(at) > OLD_AFTER_MS;

  function failed(id: string, error: unknown): void {
    const code = error instanceof CallError ? error.code : 'offline';
    if (code === 'signed_out') {
      stopped = true;
      deps.signedOut();
    } else if (PASSING.has(code)) {
      failures += 1;
      change(id, { stuck: true });
    } else change(id, { state: 'held', why: code as TErrorCode, stuck: undefined });
  }

  async function sendOne({ id, text, at }: IUnsent): Promise<void> {
    try {
      const { rev } = await deps.say({ id, text, at });
      failures = 0;
      forget(id);
      change(id, { state: 'sent', rev, stuck: undefined });
      deps.sent();
    } catch (error) {
      failed(id, error);
    }
  }

  async function run(): Promise<void> {
    if (running) return;
    running = true;
    for (;;) {
      for (const one of words)
        if (one.state === 'sending' && isOld(one)) change(one.id, { state: 'held', why: 'old' });
      const next = words.find(({ state }) => state === 'sending');
      if (stopped || !next) break;
      round = new AbortController();
      const before = failures;
      await sendOne(next);
      if (failures > before) await sleep(pauseAfter(failures), round.signal);
    }
    running = false;
  }

  return {
    words: () => words,
    begin() {
      stopped = false;
      void run();
    },
    stop() {
      stopped = true;
      round.abort();
    },
    wake: () => round.abort(),
    add(text) {
      const one: ISayInput = { id: crypto.randomUUID(), text, at: new Date().toISOString() };
      deps.kept.change((kept) => ({ ...kept, words: [...kept.words, one] }));
      set([...words, { ...one, state: 'sending' }]);
      void run();
    },
    sendNow(id) {
      const at = new Date().toISOString();
      deps.kept.change((kept) => ({
        ...kept,
        words: kept.words.map((one) => (one.id === id ? { ...one, at } : one)),
      }));
      change(id, { at, state: 'sending', why: undefined });
      void run();
    },
    discard(id) {
      forget(id);
      set(words.filter((one) => one.id !== id));
    },
    arrived(rev, ids) {
      const left = words.filter(
        (one) => !ids.has(one.id) && !(one.state === 'sent' && (one.rev ?? 0) <= rev),
      );
      if (left.length === words.length) return;
      for (const one of words) if (ids.has(one.id)) forget(one.id);
      set(left);
    },
  };
}
