/** Sends an approved letter, and never a second time when the first may have gone out. */
import { fill, visible } from '@robota-sdk/service-kit';

import { ask, LOST_MS, mailOut } from '../delivery/outside';
import { CHECK_ADDRESS } from '../directory/people';
import { receiptsFor, type TReceipt } from '../messages/post';
import { letterMail } from '../messages/post/mails';
import type { ICore } from '../person/core';
import type { IHost, IPorts, TMailAnswer } from '../person/ports';
import type { TAllowance } from './allowance';
import type { TLetterAction, TRows } from './rows';

/** After a clear refusal for now. */
const AGAIN_MS = [1, 5, 30].map((minutes) => minutes * 60_000);

/** `stopped`: the recipient wants none. `full`: everybody together has used up the day. */
type TFate = TMailAnswer | 'stopped' | 'full';

export function createSending(
  core: ICore,
  ports: IPorts,
  host: IHost,
  rows: TRows,
  allowance: TAllowance,
) {
  async function send({ id, payload, counted }: TLetterAction): Promise<TFate> {
    const { letter } = payload;
    const stopped = await ask(() => host.service.stopped(letter.to));
    if (stopped !== false) return stopped ? 'stopped' : 'later';
    const stopLink = await ask(() => host.stopLink('letters', letter.to));
    if (!stopLink) return 'later';
    if (!counted) {
      const taken = await ask(() => host.service.take('letters'));
      if (!taken) return taken === undefined ? 'later' : 'full';
      core.change(() => rows.count(id));
    }
    const { email, callMe, locale } = ports.profile.get();
    const name = visible(callMe ?? '');
    const from = { email, ...(name ? { name } : {}) };
    return mailOut(host, 'letter', letterMail({ letter, from, locale, stopLink }));
  }

  function end(
    action: TLetterAction,
    state: 'done' | 'unknown' | 'refused',
    said: keyof TReceipt['letter'],
  ) {
    rows.end(action.id, state);
    const outcome = { done: 'accepted', unknown: 'unknown', refused: 'failed' } as const;
    if (action.payload.letter.to !== CHECK_ADDRESS)
      ports.usage.mail('letter', said === 'stopped' ? 'cancelled' : outcome[state]);
    ports.thread.refresh('action', action.id);
    const text = receiptsFor(ports.profile.get()).letter[said];
    ports.thread.add({
      who: 'assistant',
      cause: 'notice',
      text: fill(text, { to: action.payload.letter.to }),
      deliver: { urgency: 'own' },
    });
  }

  /** What came of the sending that was begun as the `attempt`th; nothing when that is decided already. */
  function settle(id: string, attempt: number, fate: TFate): void {
    const action = rows.get(id);
    if (action?.kind !== 'letter' || !action.sending || action.tries !== attempt) return;
    if (fate === 'taken') return end(action, 'done', 'done');
    if (fate === 'unknown') return end(action, 'unknown', 'unknown');
    const pause = fate === 'later' ? AGAIN_MS[attempt - 1] : undefined;
    if (pause !== undefined) return rows.putOff(id, core.now() + pause);
    // What never reached the mail service costs the person none of the day's letters.
    if (fate === 'later' || fate === 'full') allowance.giveBack(id);
    end(action, 'refused', fate);
  }

  return {
    /** Writes that it begins; the letter itself leaves once that is kept. */
    begin(id: string): void {
      rows.sending(id, core.now() + LOST_MS);
      core.beside('letter', async () => {
        const action = rows.get(id);
        if (action?.kind !== 'letter') return;
        const fate = await send(action);
        core.change(() => settle(id, action.tries, fate));
      });
    },
    /** Found under way when nothing can be any more: the object was lost in between. */
    lost: (action: TLetterAction) => settle(action.id, action.tries, 'unknown'),
  };
}
