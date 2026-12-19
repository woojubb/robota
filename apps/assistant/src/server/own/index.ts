/** What the assistant prepares by itself: the briefing, and looks that were asked for. */
import { awayFrom } from '../agenda/away';
import type { ICore } from '../person/core';
import type { IFeature } from '../person/feature';
import type { IHost, IPorts, IOwn } from '../person/ports';

/** Another run of its own is open: look again after this, should nobody say that it ended. */
const BUSY_MS = 30_000;

export function createOwn(core: ICore, ports: IPorts, _host: IHost) {
  let busyUntil = 0;

  const port: IOwn = {
    ended(work, outcome) {
      busyUntil = 0;
      ports.agenda.prepared(work.occurrence, outcome);
    },
  };

  const feature: IFeature = {
    name: 'own',
    wakeAt() {
      const at = ports.agenda.prepareAt();
      return at === undefined ? undefined : Math.max(at, busyUntil);
    },
    onWake(now) {
      for (const { prepareAt: _due, ...work } of ports.agenda.toPrepare(now)) {
        const isStarted = core.change(() => {
          // Nobody would read it: the agenda says once that briefings stop.
          const isWanted = work.kind === 'look' || now < awayFrom(ports);
          if (isWanted && !ports.turns.startOwn(work)) return false;
          ports.agenda.preparing(work.occurrence);
          if (!isWanted) ports.agenda.prepared(work.occurrence, { failed: 'unavailable' });
          return true;
        });
        if (!isStarted) {
          busyUntil = now + BUSY_MS;
          return;
        }
      }
    },
  };
  return { port, feature };
}
