/**
 * The notifications of this browser as the browser itself knows them. Whether they can be on is asked
 * without a question to the person; the browser's question comes only from `subscribe`, on a press.
 */
import type { TCall } from '../app/client';
import { clearOwner, readOwner, writeOwner } from './owner';

const WORKER = '/worker.js';
const SCOPE = '/app';
const READY_MS = 10_000;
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

const keyBytes = (key: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (char) =>
    char.charCodeAt(0),
  );

function madeWith(subscription: PushSubscription, key: string): boolean {
  const used = subscription.options.applicationServerKey;
  const wanted = keyBytes(key);
  const bytes = used ? new Uint8Array(used) : new Uint8Array();
  return bytes.length === wanted.length && bytes.every((byte, index) => byte === wanted[index]);
}

async function existing(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration(SCOPE);
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function standing({ person, pushKey }: ISubscriber): Promise<TStanding> {
  if (!supported() || !pushKey) return 'impossible';
  if (Notification.permission === 'denied') return 'refused';
  const subscription = await existing();
  if (!subscription) return 'off';
  if ((await readOwner()) !== person) return 'other';
  return Notification.permission === 'granted' && madeWith(subscription, pushKey) ? 'on' : 'off';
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

async function ready(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register(WORKER, { scope: SCOPE });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('The worker did not start')), READY_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Ends what is there for another key or person, subscribes, and tells the service; all of it or nothing. */
export async function subscribe({ person, pushKey, call }: ISubscriber): Promise<void> {
  const { pushManager } = await ready();
  let subscription = await pushManager.getSubscription();
  if (subscription && (!madeWith(subscription, pushKey) || (await readOwner()) !== person)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(pushKey),
  });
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
  const subscription = await existing();
  await clearOwner();
  if (!subscription) return;
  const { endpoint } = subscription;
  await subscription.unsubscribe();
  // What is still on the screen was for this person too.
  const registration = await navigator.serviceWorker.getRegistration(SCOPE);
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
  const subscription = now === 'on' ? await existing() : null;
  if (subscription) await tell(who.call, subscription);
}
