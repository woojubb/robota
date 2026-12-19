/** Offers notifications once, after the first entry with a time of somebody who has none. */
import type { ICore } from '../person/core';
import type { IPorts } from '../person/ports';
import type { IEntry, TEntries } from './entries';
import { voiceOf } from './say';

/** An entry asked for in the conversation is answered first. */
const AFTER_ANSWER_MS = 5_000;

export function createOffer(core: ICore, ports: IPorts, entries: TEntries) {
  function make(): void {
    entries.setOffer(null);
    ports.thread.add({
      who: 'assistant',
      cause: 'notice',
      text: voiceOf(ports.profile.get()).notify,
      cards: [{ kind: 'push' }],
    });
  }

  return {
    wakeAt: () => entries.offer() ?? undefined,
    after(entry: IEntry, how: 'asked' | 'by hand'): void {
      if (entry.happensAt === null || entries.offer() !== undefined) return;
      if (ports.delivery.devices() > 0) return;
      core.change(() => {
        if (how === 'asked') entries.setOffer(core.now() + AFTER_ANSWER_MS);
        else make();
      });
    },
    due(now: number): void {
      const at = entries.offer();
      if (at === undefined || at === null || at > now) return;
      core.change(() => {
        if (ports.delivery.devices() > 0) entries.setOffer(undefined);
        else if (ports.turns.view()?.state === 'working') entries.setOffer(now + AFTER_ANSWER_MS);
        else make();
      });
    },
  };
}
