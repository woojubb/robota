/** A reminder nobody saw goes out by mail: once, unless it is certain or likely that it did not. */
import { LIMITS } from '../../shared/contract';
import { reminderMail } from '../messages/post/mails';
import type { ICore } from '../person/core';
import type { IHost, IPorts, TMailAnswer } from '../person/ports';
import { ask, LOST_MS, mailOut } from './outside';
import type { IPending, TPending } from './pending';

const MINUTE = 60_000;
/** After a clear refusal for now. */
const AGAIN_MS = [1, 5, 15].map((minutes) => minutes * MINUTE);
/** After an answer that never came, and no second time. */
const DOUBT_MS = MINUTE;

/** `full`: a limit of the day does not allow it. */
type TFate = TMailAnswer | 'full';

export function createMailing(core: ICore, ports: IPorts, host: IHost, pending: TPending) {
  /** It has not reached the person by mail, and the item says so. */
  function giveUp(pos: number, why: string): void {
    ports.thread.amend(pos, { undelivered: true });
    end(pos, why);
  }

  function end(pos: number, why: string): void {
    const uncertain = why === 'unknown' || (pending.at(pos)?.doubts ?? 0) > 0;
    ports.usage.mail('reminder', uncertain ? 'unknown' : 'failed');
    pending.done(pos);
    host.log('undelivered', { what: 'reminder mail', why });
  }

  /** A notification can stop a retry, but cannot prove what happened to an earlier attempt. */
  function stop(item: IPending): void {
    if (item.step === 'mail' && item.tries > 0)
      ports.usage.mail('reminder', item.doubts ? 'unknown' : 'cancelled');
  }

  /** One of the mails of the day, for the person and over everybody. */
  async function room(pos: number): Promise<boolean | undefined> {
    if (core.today('mails') >= LIMITS.reminderMailsPerDay) return false;
    const taken = await ask(() => host.service.take('mails'));
    if (!taken) return taken;
    return core.change(() => {
      if (!core.takeToday('mails', LIMITS.reminderMailsPerDay)) return false;
      pending.count(pos);
      return true;
    });
  }

  async function send(item: IPending, text: string): Promise<TFate> {
    const { email, zone, locale } = ports.profile.get();
    const stopLink = await ask(() => host.stopLink('reminders', email));
    if (!stopLink) return 'later';
    if (!item.counted) {
      const free = await room(item.pos);
      if (!free) return free === undefined ? 'later' : 'full';
    }
    const page = new URL('/app', host.publicUrl).href;
    const now = core.now();
    return mailOut(
      host,
      'reminder',
      reminderMail({ to: email, zone, locale, text, at: item.setAt, now, page, stopLink }),
    );
  }

  /** What came of the mail that was begun as the `attempt`th; nothing when the row went on without it. */
  function settle(pos: number, attempt: number, fate: TFate): void {
    const item = pending.at(pos);
    if (item?.step !== 'mailing' || item.tries !== attempt) return;
    if (fate === 'taken') {
      ports.usage.mail('reminder', 'accepted');
      return pending.done(pos);
    }
    if (item.shown) {
      const uncertain = item.doubts > 0 || fate === 'unknown';
      ports.usage.mail(
        'reminder',
        uncertain ? 'unknown' : fate === 'later' ? 'cancelled' : 'failed',
      );
      return pending.done(pos);
    }
    if (fate === 'refused' || fate === 'full') return giveUp(pos, fate);
    if (fate === 'unknown') {
      // It may well have arrived, so nothing says that it did not.
      if (item.doubts > 0) return end(pos, fate);
      pending.doubt(pos);
      return pending.go(pos, 'mail', core.now() + DOUBT_MS, attempt);
    }
    const pause = AGAIN_MS[attempt - item.doubts - 1];
    if (pause === undefined) return giveUp(pos, fate);
    pending.go(pos, 'mail', core.now() + pause, attempt);
  }

  return {
    shown(pos: number): void {
      const item = pending.at(pos);
      if (item) stop(item);
      pending.shown(pos);
    },
    /** Writes that it begins; the mail itself leaves once that is kept. */
    begin(item: IPending): void {
      const words = ports.thread.item(item.pos);
      if (!words || words.who === 'gone' || !ports.profile.get().mailReminders) {
        stop(item);
        pending.done(item.pos);
        return;
      }
      const attempt = item.step === 'mail' ? item.tries + 1 : 1;
      pending.go(item.pos, 'mailing', core.now() + LOST_MS, attempt);
      core.beside('reminder mail', async () => {
        const fate = await send(item, words.text);
        core.change(() => settle(item.pos, attempt, fate));
      });
    },
    /** Found under way when nothing can be any more: the object was lost in between. */
    lost: (item: IPending) => settle(item.pos, item.tries, 'unknown'),
  };
}
export type TMailing = ReturnType<typeof createMailing>;
