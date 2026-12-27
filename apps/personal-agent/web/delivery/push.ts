/**
 * Notifications while the page is closed: a worker in the page shows what the agent pushes, and the
 * browser's own push service carries it there. Everything here runs from a press of a button in
 * Settings, never when the page loads, because the browser's question about notifying is only asked
 * for a deliberate press. The page hands the browser's subscription to the agent and checks whether
 * it is still kept; it never displays a push address or key.
 */
import { browserPush, PushWorkerError } from '@robota-sdk/service-kit/web';

import { ApiError } from '../shell/client.js';
import { requestNotificationPermission } from './page-notifications.js';
import type { IPersonalApi } from '../shell/client.js';
import type { IPushStatusView } from '../../src/delivery/contract.js';

/** A stable registration that does not control the authenticated page or another app's pages. */
export const PUSH_WORKER = '/push-worker.js';
export const PUSH_SCOPE = '/__robota_personal_push__/';
export const personalPush = browserPush({
  scope: PUSH_SCOPE,
  script: PUSH_WORKER,
  readyMs: 15_000,
  page: () => window,
});

/** Whether this browser can take a push: a worker, the push manager and notifications, on a secure page. */
export function pushSupported(): boolean {
  try {
    return (
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator &&
      navigator.serviceWorker !== undefined &&
      typeof window !== 'undefined' &&
      'PushManager' in window &&
      typeof Notification !== 'undefined'
    );
  } catch {
    // allow-fallback: a browser that refuses to say has no push to offer.
    return false;
  }
}

/**
 * Stop this page's push worker. The agent forgets the address it is told of; one that cannot be told
 * is dropped by the agent when its push service answers that it is gone.
 */
async function forgetPage(api: IPersonalApi): Promise<void> {
  const registration = await personalPush.registration();
  if (!registration) return;
  try {
    const subscription = await registration.pushManager.getSubscription();
    if (subscription && personalPush.owns(registration)) {
      const { endpoint } = subscription;
      await subscription.unsubscribe();
      await api.unsubscribePush(endpoint);
    }
  } catch {
    // allow-fallback: a failed unsubscribe must not keep the worker registered.
  }
  if (personalPush.owns(registration)) await registration.unregister().catch(() => undefined);
}

export type TEnabled =
  | { readonly state: 'on'; readonly subscribed: number }
  | { readonly state: 'off'; readonly subscribed?: number }
  | { readonly state: 'blocked' };

/**
 * Turn push on for this browser. The question about notifying comes first, in the press's own turn (a
 * browser honours the gesture only briefly), so a refusal leaves nothing registered; then the worker is
 * registered and the browser subscribes with the agent's public key. A refused subscription is kept
 * in the browser in case another tab is using it; an uncertain response is checked before cleanup.
 */
export async function enablePush(api: IPersonalApi): Promise<TEnabled> {
  const permission = await requestNotificationPermission();
  if (permission !== 'granted') return { state: permission === 'denied' ? 'blocked' : 'off' };
  const subscription = await personalPush
    .subscribe(
      async () => (await api.pushKey()).publicKey,
      () => true,
    )
    .catch((error: unknown) => {
      if (!(error instanceof PushWorkerError)) throw error;
      throw new Error(
        error.reason === 'timeout'
          ? 'The worker did not start'
          : 'Another worker already uses the notification scope',
      );
    });
  let status: IPushStatusView;
  try {
    status = await api.subscribePush(subscription.toJSON());
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) throw error;
    const checked = await api.pushStatus(subscription.endpoint).catch(() => undefined);
    if (checked?.current === true) status = checked;
    else throw error;
  }
  const current = await api.pushStatus(subscription.endpoint).catch(() => status);
  if (current.current === false) return { state: 'off', subscribed: current.subscribed };
  return { state: 'on', subscribed: current.subscribed };
}

/** Turn push off for this browser; how many browsers remain subscribed. */
export async function disablePush(api: IPersonalApi): Promise<IPushStatusView> {
  await forgetPage(api);
  return api.pushStatus();
}

/** Stop this agent's worker here and remove every browser from the agent. */
export async function disableAllPush(api: IPersonalApi): Promise<IPushStatusView> {
  if (pushSupported()) await forgetPage(api).catch(() => undefined);
  return api.clearPushSubscriptions();
}
