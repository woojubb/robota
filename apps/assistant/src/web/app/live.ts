/** The desk of one signed-in person: what the page knows, kept up to date, and what one can do. */
import type { IStart } from '../../shared/contract';
import { unsubscribe } from '../push/browser';
import { startOver } from './address';
import { ask, failureOf, namedAs, type TCall } from './client';
import type { IDesk, IDeskActions } from './desk';
import { openKept } from './kept';
import { fromStart, withChanges, withOlder } from './known';
import { createOutbox } from './outbox';
import { createReader } from './reader';

/** One lost answer is no news; two in a row are. */
const OFFLINE_AFTER = 2;
/** More than one day brings. Older items wait for no notification and no mail any more. */
const SHOWN_KEPT = 200;
const DAY_MS = 86_400_000;

export interface ILive {
  desk(): IDesk;
  subscribe(listener: () => void): () => void;
  actions: Omit<IDeskActions, 'editEntry'>;
  /** Starts reading and sending; gives back how to end it. */
  begin(): () => void;
}

const isSignedOut = (error: unknown) => failureOf(error) === 'signed_out';

export function createLive(start: IStart, deps: { call: TCall; signedOut(): void }): ILive {
  const { person } = start;
  const kept = openKept(person);
  const listeners = new Set<() => void>();
  let known = fromStart(start);
  let wanted = start.lists;
  let failures = 0;
  let older: IDesk['older'] = 'idle';
  let seenUpTo = known.items.at(-1)?.pos ?? 0;
  const toReport = new Set<number>();
  let reporting = false;

  const call = (async (...input: Parameters<TCall>) => {
    try {
      return await deps.call(...input);
    } catch (error) {
      if (isSignedOut(error)) deps.signedOut();
      throw error;
    }
  }) as TCall;
  const headers = namedAs(person);

  let desk: IDesk;
  const compose = (): IDesk => ({
    ...known,
    older,
    unsent: outbox.words(),
    unread: known.items.filter(({ pos, who }) => pos > seenUpTo && who === 'assistant').length,
    offline: failures >= OFFLINE_AFTER,
  });
  const publish = () => {
    desk = compose();
    for (const listener of listeners) listener();
  };

  const outbox = createOutbox({
    kept,
    say: (words) => deps.call('POST /messages', { body: words }),
    changed: () => publish(),
    sent: () => reader.wake(),
    signedOut: deps.signedOut,
  });
  // Words that were taken just before a reload stand in the conversation already.
  outbox.arrived(known.rev, new Set(known.items.map(({ id }) => id)));
  desk = compose();

  // An offline or background page might never receive the server's expiry change.
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let resumingViews = false;
  function expireViews(dropAll = false) {
    clearTimeout(expiry);
    if (!known.browser) return;
    const now = performance.now();
    const remaining = dropAll ? [] : known.browser.filter((p) => p.person === person && p.expiresAt > now);
    if (remaining.length !== known.browser.length) {
      known = { ...known, browser: remaining.length ? remaining : undefined };
      publish();
    }
    if (remaining.length) {
      const next = Math.min(...remaining.map((p) => p.expiresAt));
      expiry = setTimeout(() => expireViews(), next - now);
    }
  }
  const hideViews = () => {
    if (known.browser) resumingViews = true;
    expireViews(true);
  };
  const visible = () => document.visibilityState === 'visible';
  const reader = createReader({
    read,
    visible,
    expecting: () =>
      known.turn?.state === 'working' || outbox.words().some(({ state }) => state !== 'held'),
    reached(well) {
      const before = desk.offline;
      failures = well ? 0 : failures + 1;
      if (before !== failures >= OFFLINE_AFTER) publish();
    },
    signedOut: deps.signedOut,
  });

  async function read(waitSeconds: number, signal: AbortSignal): Promise<boolean> {
    await readLists(signal);
    const requestedAt = performance.now();
    const changes = await deps.call('GET /changes', {
      query: {
        after: String(known.rev),
        wait: String(resumingViews && visible() ? 0 : waitSeconds),
        looking: visible() ? '1' : '0',
      },
      signal,
    });
    if (signal.aborted) return false;
    const news = changes.rev !== known.rev;
    known = withChanges(known, changes, requestedAt);
    if (visible()) {
      resumingViews = false;
      expireViews();
    } else hideViews();
    wanted = changes.lists;
    outbox.arrived(known.rev, new Set(changes.items.map(({ id }) => id)));
    publish();
    void report();
    await readLists(signal);
    return news;
  }

  async function readLists(signal: AbortSignal): Promise<void> {
    const readers = {
      agenda: async () => ({ entries: (await deps.call('GET /agenda', { signal })).entries }),
      memory: async () => ({ memories: (await deps.call('GET /memories', { signal })).memories }),
      profile: async () => ({ profile: (await deps.call('GET /profile', { signal })).profile }),
    };
    const names = Object.keys(readers) as (keyof typeof readers)[];
    const now = wanted;
    await Promise.all(
      names
        .filter((name) => known.lists[name] !== now[name])
        .map(async (name) => {
          const part = await readers[name]();
          known = { ...known, ...part, lists: { ...known.lists, [name]: now[name] } };
          publish();
        }),
    );
  }

  async function loadOlder(until?: number): Promise<void> {
    if (older === 'loading' || !known.more) return;
    older = 'loading';
    publish();
    try {
      do {
        const before = known.from;
        const answer = await call('GET /thread', { query: { before: String(before) } });
        known = withOlder(known, answer);
        if (known.from === before) known = { ...known, more: false };
      } while (until !== undefined && known.more && known.from > until);
      older = 'idle';
    } catch {
      older = 'failed';
    }
    publish();
  }

  /** What could not be reported now is tried again with the next answer of the server. */
  async function report(): Promise<void> {
    if (reporting) return;
    reporting = true;
    try {
      // The newest first: a reminder goes out as a notification when its report takes long.
      while (toReport.size > 0) {
        const pos = Math.max(...toReport);
        await call('POST /shown', { body: { pos } });
        toReport.delete(pos);
        kept.change((now) => ({ ...now, shown: [...now.shown, pos].slice(-SHOWN_KEPT) }));
      }
    } catch {
      // The positions stay in the list.
    }
    reporting = false;
  }

  /** For the next person at this browser. */
  function leaveNothing(): void {
    outbox.stop();
    kept.clear();
    startOver();
    deps.signedOut();
  }

  const wake = () => {
    if (!visible()) hideViews();
    reader.wake();
    outbox.wake();
  };

  return {
    desk: () => desk,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    begin() {
      if (visible()) expireViews();
      else hideViews();
      reader.begin();
      outbox.begin();
      document.addEventListener('visibilitychange', wake);
      addEventListener('focus', wake);
      addEventListener('pagehide', hideViews);
      addEventListener('online', wake);
      return () => {
        document.removeEventListener('visibilitychange', wake);
        removeEventListener('focus', wake);
        removeEventListener('pagehide', hideViews);
        clearTimeout(expiry);
        removeEventListener('online', wake);
        reader.stop();
        outbox.stop();
      };
    },
    actions: {
      call,
      refresh: () => reader.wake(),
      signedOut: deps.signedOut,
      async signOut() {
        // First here, so that the browser shows nothing of the person whatever else fails.
        await unsubscribe(person).catch(() => undefined);
        try {
          await ask('DELETE', '/session', { headers });
        } catch (error) {
          // It had ended already, or somebody else is signed in here by now.
          if (!isSignedOut(error)) throw error;
        }
        leaveNothing();
      },
      async leave(confirm) {
        // Here the service may still refuse, and then everything stays as it was.
        await ask('DELETE', '/account', { body: { confirm }, headers });
        await unsubscribe(person).catch(() => undefined);
        leaveNothing();
      },
      say: (text) => outbox.add(text),
      sendNow: (id) => outbox.sendNow(id),
      discard: (id) => outbox.discard(id),
      loadOlder: (until) => void loadOlder(until),
      shown({ pos, who, at }) {
        if (who !== 'assistant' || Date.now() - Date.parse(at) > DAY_MS) return;
        if (kept.read().shown.includes(pos)) return;
        toReport.add(pos);
        void report();
      },
      seen() {
        seenUpTo = known.items.at(-1)?.pos ?? 0;
        if (desk.unread > 0) publish();
      },
      kept,
    },
  };
}
