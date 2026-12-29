/** Reaches the person when they are not looking: a notification, and a mail when none was seen. */
import type { ICore } from '../person/core';
import { refuse, type IFeature } from '../person/feature';
import type { IDelivery, IHost, IPorts } from '../person/ports';
import { createDevices, DEVICE_TABLE } from './devices';
import { createMailing } from './mailing';
import { createPending, PENDING_TABLES, type IPending } from './pending';
import { createPushing } from './pushing';

/** A visible page has so long to say that it showed what it was given. */
const PAGE_MS = 10_000;

export function createDelivery(core: ICore, ports: IPorts, host: IHost) {
  const devices = createDevices(core);
  const pending = createPending(core.sql);
  const mailing = createMailing(core, ports, host, pending);
  const pushing = createPushing(core, ports, host, pending, devices);
  /** Until when the visible page of a session waits for changes. */
  const pages = new Map<string, number>();
  const isLooking = () => [...pages.values()].some((until) => until > core.now());

  const port: IDelivery = {
    announce(pos, urgency, at) {
      // What the assistant says by itself is never mailed, so without a device it stays in the conversation.
      if (urgency === 'own' && devices.count() === 0) return;
      const now = core.now();
      core.change(() =>
        pending.add({
          pos,
          urgency,
          actAt: isLooking() ? now + PAGE_MS : now,
          setAt: at ?? now,
          toldAt: now,
        }),
      );
    },
    looking(session, until) {
      pages.set(session, until);
      // A visible page that asks for changes is about to show all there are. For a time the person set that
      // is not enough: there the page has to say so.
      if (until > core.now() && pending.ownWaiting()) core.change(() => pending.ownSeen());
    },
    isLooking,
    devices: devices.count,
    sessionEnded(session) {
      pages.delete(session);
      devices.sessionEnded(session);
    },
  };

  /** One notification for all of it, once quiet hours are over. */
  function pushOwn(own: readonly IPending[]): void {
    if (own.length === 0) return;
    const quietUntil = ports.profile.quietUntil(core.now());
    if (quietUntil !== undefined)
      for (const { pos, tries } of own) pending.go(pos, 'push', quietUntil, tries);
    else if (devices.count() === 0) for (const { pos } of own) pending.done(pos);
    else pushing.begin(own);
  }

  function goOn(due: readonly IPending[]): void {
    const own: IPending[] = [];
    for (const item of due) {
      const { step, urgency } = item;
      const toPush = step === 'push' || (step === 'pushing' && pushing.isWorthAgain(item));
      if (step === 'mailing') mailing.lost(item);
      else if (urgency === 'own') {
        if (toPush) own.push(item);
        else pending.done(item.pos);
      } else if (toPush && devices.count() > 0) pushing.begin([item]);
      else mailing.begin(item);
    }
    pushOwn(own);
  }

  const feature = {
    name: 'delivery',
    tables: [
      [DEVICE_TABLE, ...PENDING_TABLES],
      ['ALTER TABLE deliveries ADD COLUMN shown INTEGER NOT NULL DEFAULT 0'],
    ],
    routes: {
      'PUT /devices': ({ body, session }) => ({ devices: devices.keep(body, session) }),
      'DELETE /devices': ({ body }) => {
        const { endpoint } = body;
        return {
          devices: devices.drop(typeof endpoint === 'string' ? endpoint : refuse('invalid')),
        };
      },
      'POST /shown': ({ body }) => {
        const pos = Number.isSafeInteger(body['pos']) ? Number(body['pos']) : 0;
        if (pos < 1) refuse('invalid');
        core.change(() => {
          ports.profile.visited();
          mailing.shown(pos);
        });
        return {};
      },
    },
    wakeAt: pending.nextAt,
    onWake: () => core.change(() => goOn(pending.due(core.now()))),
    export: () => ({ devices: devices.export() }),
  } satisfies IFeature;
  return { port, feature };
}
