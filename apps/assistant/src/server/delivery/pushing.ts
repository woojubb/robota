/** Sends one notification to every device, and decides what follows from what the push services say. */
import { fill, oneLine } from '@robota-sdk/service-kit';

import { words } from '../messages/post';
import { timeOf } from '../messages/post/clock';
import { shortened } from '../messages/post/mails';
import type { ICore } from '../person/core';
import type { IHost, IPorts, IPushMessage, TPushAnswer } from '../person/ports';
import type { TDevices } from './devices';
import { within } from './outside';
import type { IPending, TPending } from './pending';

const PUSH_MS = 8_000;
const LOST_MS = 30_000;
/** When no push service had time for it. */
const AGAIN_MS = [20_000, 60_000, 300_000];
const BODY_CHARS = 250;
/** So long after it was told, a reminder nobody reported as shown goes out by mail. */
export const SEEN_WITHIN_MS = 180_000;

export function createPushing(
  core: ICore,
  ports: IPorts,
  host: IHost,
  pending: TPending,
  devices: TDevices,
) {
  function messageOf(item: IPending, text: string, more: number): IPushMessage {
    const { locale, zone } = ports.profile.get();
    const { push } = words[locale];
    const time = timeOf(item.setAt, core.now(), { locale, zone });
    const body = shortened(oneLine(text), BODY_CHARS);
    return {
      title: item.urgency === 'set' ? fill(push.timed, { time }) : push.title,
      body: more > 0 ? fill(push.more, { text: body, count: String(more) }) : body,
      pos: item.pos,
    };
  }

  async function toAll(message: IPushMessage): Promise<TPushAnswer[]> {
    return Promise.all(
      devices.all().map(async (device) => {
        const said = await within<TPushAnswer>(PUSH_MS, () => host.push(device, message), 'later');
        if (said === 'gone') devices.drop(device.endpoint);
        return said;
      }),
    );
  }

  /** When a reminder goes out by mail if nobody reports it as shown; never when it may not. */
  const mailAt = (item: IPending): number | undefined =>
    item.urgency === 'set' && ports.profile.get().mailReminders
      ? item.toldAt + SEEN_WITHIN_MS
      : undefined;

  /** Nobody has it: again in a while, or by mail when that comes first, or not at all. */
  function failed(item: IPending, worthAgain: boolean): void {
    const now = core.now();
    const pause = worthAgain ? AGAIN_MS[item.tries - 1] : undefined;
    const mail = mailAt(item);
    if (pause !== undefined && (mail === undefined || now + pause < mail))
      pending.go(item.pos, 'push', now + pause, item.tries);
    else if (mail === undefined) pending.done(item.pos);
    else pending.go(item.pos, 'mail', worthAgain ? Math.max(now, mail) : now, 0);
  }

  function settle(pos: number, said: readonly TPushAnswer[]): void {
    for (const item of pending.pushed(pos)) {
      if (!said.includes('taken')) failed(item, said.includes('later'));
      else if (item.urgency === 'own') pending.done(item.pos);
      else {
        pending.go(item.pos, 'seen', Math.max(core.now(), item.toldAt + SEEN_WITHIN_MS), 0);
      }
    }
  }

  return {
    /** One notification for all of these, which names the newest. It leaves once its beginning is kept. */
    begin(items: readonly IPending[]): void {
      const there = items.filter(({ pos }) => {
        const item = ports.thread.item(pos);
        if (item && item.who !== 'gone') return true;
        pending.done(pos);
        return false;
      });
      const newest = there.at(-1);
      if (!newest) return;
      const tries = Math.max(...there.map((item) => item.tries)) + 1;
      for (const { pos } of there) pending.pushing(pos, newest.pos, core.now() + LOST_MS, tries);
      const text = ports.thread.item(newest.pos)?.text ?? '';
      const message = messageOf(newest, text, there.length - 1);
      core.beside('notification', async () => {
        const said = await toAll(message);
        core.change(() => settle(newest.pos, said));
      });
    },
    /**
     * Whether one that was found under way when nothing can be any more, because the object was lost in
     * between, is sent again. A repeat takes the place of what did arrive.
     */
    isWorthAgain: (item: IPending) =>
      item.tries <= AGAIN_MS.length && core.now() < (mailAt(item) ?? Infinity),
  };
}
export type TPushing = ReturnType<typeof createPushing>;
