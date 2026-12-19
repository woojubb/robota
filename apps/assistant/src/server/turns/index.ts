/** Answers what the person says: at most one run at a time for them, one for the assistant itself. */
import { bounded } from '@robota-sdk/service-kit';

import { LIMITS } from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse, type IFeature } from '../person/feature';
import type { IHost, IPorts, ITurns } from '../person/ports';
import { runsOn } from '../platform-runs';
import { createDrive } from './drive';
import { createDrops } from './drops';
import { createEnds } from './ends';
import { createInput } from './input';
import { TURN_TABLES, createStore, type ITurn, type TLane } from './store';

/** Longer than any one call to the outside takes, with its repetition. */
const LOOK_AGAIN_MS = 45_000;
/** How long after its time a look or a briefing is still worth telling. */
const OWN_LATE_MS = 20 * 60_000;
/** Words from long ago are not taken for older than this. */
const LATE_MS = 86_400_000;
const LANES: readonly TLane[] = ['asked', 'own'];

/** Made by the page. Short ones are the app's own, such as that of its first words. */
const idOf = (value: unknown): string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{8,64}$/u.test(value) ? value : refuse('invalid');

export function createTurns(core: ICore, ports: IPorts, host: IHost) {
  let leaving = false;
  const closed = () => leaving;
  const store = createStore(core.sql);
  const drops = createDrops(core, host, closed, LOOK_AGAIN_MS);
  const input = createInput(core, ports, store);
  const ends = createEnds(core, ports, store, drops, input);
  const parts = {
    core,
    ports,
    host,
    store,
    input,
    ends,
    drops,
    closed,
    lookAgainMs: LOOK_AGAIN_MS,
  };
  const drives = { asked: createDrive('asked', parts), own: createDrive('own', parts) };

  const port: ITurns = {
    kick() {
      if (leaving) return;
      if (!store.open('asked') && ports.thread.waiting().length > 0) core.change(input.begin);
      const turn = store.open('asked');
      // One that waits for the platform keeps to its pauses, however much is said meanwhile.
      if (turn && !turn.reason) drives.asked.go();
    },

    view() {
      const turn = store.lastAsked();
      if (!turn || turn.state === 'done' || turn.state === 'stopped') return undefined;
      const { id, reason, doing = 'thinking', query } = turn;
      if (turn.state === 'failed')
        return input.wordsOf(id).length > 0
          ? { id, state: 'failed', ...(reason ? { reason } : {}) }
          : undefined;
      if (reason) return { id, state: 'waiting', reason };
      return { id, state: 'working', doing, ...(query ? { query } : {}) };
    },

    startOwn(work) {
      if (leaving) return false;
      if (store.ofOccurrence(work.occurrence)) return true;
      if (store.open('own')) return false;
      const now = core.now();
      core.change(() =>
        store.insert({
          id: core.newId(),
          lane: 'own',
          run: core.newId(),
          work,
          tryAt: now,
          giveUpAt: Math.max(work.tellAt, now) + OWN_LATE_MS,
        }),
      );
      drives.own.go();
      return true;
    },

    async close() {
      leaving = true;
      const open = LANES.flatMap((lane) => store.open(lane) ?? []);
      core.change(() => {
        for (const turn of open) store.end(turn, 'stopped', core.now());
      });
      // A run that ends answers the question that is held open about it.
      const runs = runsOn(host.platform);
      await Promise.allSettled(
        open.filter(({ state }) => state === 'sent').map(({ run }) => runs.cancelRun(run)),
      );
      await Promise.all([drives.asked.idle(), drives.own.idle(), drops.idle()]);
    },
  };

  /** The model's amount of the day. What was accepted before it was used up is still answered. */
  function refuseWhenUsedUp(): void {
    if (core.today('units') >= LIMITS.unitsPerDay) refuse('person_daily_limit');
  }

  function say(body: Record<string, unknown>): void {
    const id = idOf(body['id']);
    const text = bounded(body['text'], LIMITS.messageChars, { multiline: true });
    const written = typeof body['at'] === 'string' ? Date.parse(body['at']) : Number.NaN;
    if (!text || Number.isNaN(written)) refuse('invalid');
    if (leaving) refuse('unavailable');
    if (core.sql.all('SELECT 1 FROM thread WHERE id = ?', id).length > 0) return;
    if (ports.thread.waiting().length >= LIMITS.waitingMessages) refuse('full');
    refuseWhenUsedUp();
    const now = core.now();
    const at = Math.min(now, Math.max(written, now - LATE_MS));
    core.change(() => {
      if (!core.takeToday('messages', LIMITS.messagesPerDay)) refuse('person_daily_limit');
      ports.thread.add({ id, who: 'person', cause: 'said', text, at });
      input.begin();
    });
  }

  /** A turn of the person, by its id from a page. */
  const asked = (id = ''): ITurn => {
    const turn = store.byId(id);
    return turn?.lane === 'asked' ? turn : refuse('not_found');
  };
  const isOpen = (turn: ITurn): boolean => store.open('asked')?.id === turn.id;
  const rev = () => ({ rev: core.revs().rev });

  /** The same words once more, as a turn with a run of its own. */
  function again(turn: ITurn): void {
    const words = input.wordsOf(turn.id);
    // Another page was faster: its turn has the words now.
    if (words.length === 0) return;
    if (turn.state !== 'failed' || store.lastAsked()?.id !== turn.id) refuse('conflict');
    refuseWhenUsedUp();
    core.change(() =>
      ports.thread.take(
        words.map(({ pos }) => pos),
        input.open(),
      ),
    );
  }

  const feature: IFeature = {
    name: 'turns',
    tables: TURN_TABLES,
    routes: {
      'POST /messages': ({ body }) => {
        say(body);
        port.kick();
        return rev();
      },
      'DELETE /turns/:id/words': ({ params: [id = ''] }) => {
        const turn = store.byId(id);
        if (turn && isOpen(turn)) refuse('conflict');
        const items = ports.thread.ofTurns([id]);
        if (items.length > 0) ports.thread.remove(items.map(({ pos }) => pos));
        return rev();
      },
      'POST /turns/:id/again': ({ params: [id] }) => {
        again(asked(id));
        port.kick();
        return rev();
      },
      'POST /turns/:id/stop': ({ params: [id] }) => {
        const turn = asked(id);
        if (isOpen(turn)) ends.stop(turn);
        port.kick();
        return rev();
      },
    },
    wakeAt() {
      if (leaving) return undefined;
      const times = [store.nextTry(), drops.nextTry()].filter((at) => at !== undefined);
      return times.length > 0 ? Math.min(...times) : undefined;
    },
    onWake(now) {
      for (const lane of LANES) drives[lane].wake(now);
      drops.wake(now);
    },
  };
  return { port, feature };
}
