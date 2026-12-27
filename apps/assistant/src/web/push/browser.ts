/**
 * The notifications of this browser as the browser itself knows them. Whether they can be on is asked
 * without a question to the person; the browser's question comes only from `subscribe`, on a press.
 */
import { browserPush, madeWithPushKey } from '@robota-sdk/service-kit/web';

import type { TCall } from '../app/client';
import { clearOwner, readOwner, writeOwner } from './owner';

const push = browserPush({
  scope: '/app',
  script: '/worker.js',
  readyMs: 10_000,
  page: () => window,
});
const LABEL_CHARS = 80;

export type TStanding = 'impossible' | 'refused' | 'off' | 'on' | 'other';
export interface ISubscriber {
  person: string;
  pushKey: string;
  call: TCall;
}

const supported = (): boolean =>
  window.isSecureContext &&
  'serviceWorker' in navigator &&
  'PushManager' in window &&
  'Notification' in window;

export async function standing({ person, pushKey }: ISubscriber): Promise<TStanding> {
  if (!supported() || !pushKey) return 'impossible';
  if (Notification.permission === 'denied') return 'refused';
  const subscription = await push.current();
  if (!subscription) return 'off';
  if ((await readOwner()) !== person) return 'other';
  return Notification.permission === 'granted' && madeWithPushKey(subscription, pushKey)
    ? 'on'
    : 'off';
}

/** A name for this browser, as far as it gives one. */
function label(): string {
  const { userAgentData, platform } = navigator as Navigator & {
    userAgentData?: { brands: { brand: string }[]; platform: string };
  };
  const brand = userAgentData?.brands.map((one) => one.brand).find((one) => !/not/iu.test(one));
  const name = [brand, userAgentData?.platform ?? platform].filter(Boolean).join(', ');
  return name.slice(0, LABEL_CHARS) || 'browser';
}

async function tell(call: TCall, subscription: PushSubscription): Promise<void> {
  const { endpoint, keys } = subscription.toJSON();
  await call('PUT /devices', {
    body: {
      endpoint: endpoint ?? subscription.endpoint,
      keys: { p256dh: keys?.['p256dh'] ?? '', auth: keys?.['auth'] ?? '' },
      label: label(),
    },
  });
}

/** Ends what is there for another key or person, subscribes, and tells the service; all of it or nothing. */
export async function subscribe({ person, pushKey, call }: ISubscriber): Promise<void> {
  const subscription = await push.subscribe(
    () => pushKey,
    async () => (await readOwner()) === person,
  );
  try {
    await tell(call, subscription);
    await writeOwner(person);
  } catch (error) {
    await subscription.unsubscribe().catch(() => false);
    throw error;
  }
}

/** Ends what this person turned on here; a page they left open does not touch those of the next. */
export async function unsubscribe(person: string, call?: TCall): Promise<void> {
  if (supported() && (await readOwner()) === person) await end(call);
}

/** In the browser first: what the service still sends then reaches nobody. */
async function end(call?: TCall): Promise<void> {
  const subscription = await push.current();
  await clearOwner();
  if (!subscription) return;
  const { endpoint } = subscription;
  await subscription.unsubscribe();
  // What is still on the screen was for this person too.
  const registration = await push.registration();
  for (const shown of (await registration?.getNotifications()) ?? []) shown.close();
  await call?.('DELETE /devices', { body: { endpoint } });
}

/**
 * For the start of the page: what another person turned on here ends, and one's own is told to the
 * service again, because it belongs to the session and may have been dropped in the meantime.
 */
export async function settle(who: ISubscriber): Promise<void> {
  const now = await standing(who);
  if (now === 'other') return end();
  const subscription = now === 'on' ? await push.current() : null;
  if (subscription) await tell(who.call, subscription);
}
