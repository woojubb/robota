/** Answers what the person says: at most one run at a time for them, one for the assistant itself. */
import { bounded } from '@robota-sdk/service-kit';

import { LIMITS } from '../../shared/contract';
import { words as threadWords } from '../messages/thread';
import type { ICore } from '../person/core';
import { refuse, type IFeature } from '../person/feature';
import type { IHost, IPorts, ITurns } from '../person/ports';
import { isUsedUp, messagesLeft } from './amounts';
import { createPreviews } from './browser';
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
  // Leaving stops callers, but the runs they left must still be settled and deleted.
  const drops = createDrops(core, host, () => false, LOOK_AGAIN_MS);
  const input = createInput(core, ports, store);
  const previews = createPreviews(core, host, store, ports);
  const ends = createEnds(core, ports, store, drops, input, previews);
  const parts = {
    core,
    ports,
    host,
    store,
    input,
    ends,
    previews,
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

    connectionChanged(name) {
      const turn = store.open('asked');
      if (!turn || (turn.state !== 'ready' && turn.state !== 'sent')) return;
      let contains = false;
      try {
        const body = JSON.parse(turn.request) as {
          request?: { mcpServers?: { name: string }[]; tools?: { name: string }[] };
        };
        contains = body.request?.mcpServers?.some((server) => server.name === name) === true ||
          body.request?.tools?.some((tool) => tool.name.startsWith(`companion_${name}_`) ||
            tool.name.startsWith(`personal_${name}_`)) === true;
      } catch {
        // An older malformed request cannot be used to grant this connection.
      }
      if (contains) {
        drives.asked.stop(turn.id);
        ports.thread.add({
          who: 'assistant',
          cause: 'notice',
          text: threadWords[ports.profile.locale()].connectionChanged,
          turn: turn.id,
          deliver: { urgency: 'own' },
        });
      }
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

    async close(): Promise<boolean> {
      leaving = true;
      previews.clear();
      await Promise.all([drives.asked.idle(), drives.own.idle()]);
      // A final platform response could arrive while the callers were winding down.
      previews.clear();
      core.change(() => {
        for (const lane of LANES) {
          const turn = store.open(lane);
          if (!turn) continue;
          ports.mcpApprovals.cancelRun(turn.run);
          drops.abandoned(turn.run, turn.state === 'sent');
          // A ready PUT may have arrived; cleanup needs its exact body to prove ownership.
          store.end(
            turn,
            'stopped',
            core.now(),
            undefined,
            turn.state === 'ready' || turn.state === 'sent',
          );
          ports.mcpApprovals.finishRun(turn.run);
        }
      });
      // A restarted object has no in-memory queue for rows an earlier attempt left behind.
      drops.wake(core.now());
      // Beside work starts in the next microtask after its transaction commits.
      await Promise.resolve();
      await drops.idle();
      return drops.nextTry() === undefined;
    },
  };

  function say(body: Record<string, unknown>): void {
    const id = idOf(body['id']);
    const text = bounded(body['text'], LIMITS.messageChars, { multiline: true });
    const written = typeof body['at'] === 'string' ? Date.parse(body['at']) : Number.NaN;
    if (!text || Number.isNaN(written)) refuse('invalid');
    if (leaving) refuse('unavailable');
    if (core.sql.all('SELECT 1 FROM thread WHERE id = ?', id).length > 0) return;
    if (ports.thread.waiting().length >= LIMITS.waitingMessages) refuse('full');
    if (messagesLeft(core) === 0) refuse('person_daily_limit');
    const now = core.now();
    const at = Math.min(now, Math.max(written, now - LATE_MS));
    core.change(() => {
      core.countToday('messages', 1);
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
    if (isUsedUp(core)) refuse('person_daily_limit');
    core.change(() => {
      ports.thread.take(
        words.map(({ pos }) => pos),
        input.open(),
      );
      // What stays with the old turn is the word that there was no answer.
      ports.thread.remove(ports.thread.ofTurns([turn.id]).map(({ pos }) => pos));
    });
  }

  const feature = {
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
        if (isOpen(turn)) drives.asked.stop(turn.id);
        port.kick();
        return rev();
      },
    },
    wakeAt() {
      if (leaving) return undefined;
      const times = [store.nextTry(), drops.nextTry(), previews.wakeAt()].filter((at) => at !== undefined);
      return times.length > 0 ? Math.min(...times) : undefined;
    },
    onWake(now) {
      for (const lane of LANES) drives[lane].wake(now);
      drops.wake(now);
      previews.expire(now);
    },
  } satisfies IFeature;
  return { port, feature, previews };
}
