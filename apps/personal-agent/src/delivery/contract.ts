/**
 * The delivery's routes: the person's limits on what the agent may push to them, the address to be
 * notified at, the messages the open page shows, and the browsers that take a push while it is closed.
 * What an answer holds never repeats an address, its token or a browser's keys.
 */
import { answers, del, get, post, put, takes } from '../base/contract/route.js';

/** The person's limits on what the agent may push to them; times are `HH:MM` in the agent machine's local time. */
export interface IDeliverySettingsView {
  readonly dailyLimit: number;
  readonly quietHours: { readonly enabled: boolean; readonly from: string; readonly to: string };
  readonly digest: { readonly enabled: boolean; readonly at: string };
}

/** What a change of the limits names; the delivery reads it whole and refuses it when any part is not valid. */
export interface IDeliverySettingsChange {
  readonly dailyLimit?: number;
  readonly quietHours?: Partial<IDeliverySettingsView['quietHours']>;
  readonly digest?: Partial<IDeliverySettingsView['digest']>;
}

export interface IDeliveryStatusView {
  readonly settings: IDeliverySettingsView;
  readonly today: { readonly sent: number; readonly limit: number };
  readonly waitingInDigest: number;
  readonly offersWaitingInDigest?: number;
}

export type TWebhookFormat = 'plain' | 'json';

/** The address the person gave to be notified at, as the agent tells it: never the address, only its host. */
export interface IWebhookView {
  readonly configured: boolean;
  readonly host?: string;
  readonly format: TWebhookFormat;
}

/** The address the person typed, which goes with this one request and is not kept by the page. */
export interface IWebhookInput {
  readonly url: string;
  readonly format: TWebhookFormat;
}

/** One message for the open page to show the person, as plain text. */
export interface IBrowserNotificationView {
  readonly id: number;
  readonly at: string;
  readonly kind: 'question' | 'digest' | 'offer' | 'test';
  readonly title: string;
  readonly text: string;
}

/** What the open page fetches: the messages after the last one it saw. */
export interface INotificationsAfter {
  readonly after?: number;
}

/** How many browsers are subscribed and, when checked, whether this browser is among them. */
export interface IPushStatusView {
  readonly subscribed: number;
  readonly supported: boolean;
  readonly current?: boolean;
}

/** A browser's subscription as the browser gives it (`PushSubscription.toJSON()`); the agent reads it whole. */
export interface IPushSubscriptionInput {
  readonly endpoint: string;
  readonly expirationTime?: number | null;
  readonly keys?: { readonly p256dh?: string; readonly auth?: string };
}

export interface IPushEndpoint {
  readonly endpoint: string;
}

export const DELIVERY_ROUTES = {
  status: get('delivery', answers<IDeliveryStatusView>()),
  save: put('delivery', answers<IDeliveryStatusView>(), takes<IDeliverySettingsChange>()),
  webhook: get('delivery/webhook', answers<IWebhookView>()),
  saveWebhook: put('delivery/webhook', answers<IWebhookView>(), takes<IWebhookInput>()),
  removeWebhook: del('delivery/webhook', answers<IWebhookView>()),
  testWebhook: post('delivery/webhook/test', answers<{ readonly ok: true }>()),
  notifications: get(
    'notifications',
    answers<{
      readonly messages: readonly IBrowserNotificationView[];
      readonly latest: number;
    }>(),
    takes<INotificationsAfter>(),
  ),
  pushStatus: get('push', answers<IPushStatusView>()),
  checkPush: post('push/status', answers<IPushStatusView>(), takes<Partial<IPushEndpoint>>()),
  pushKey: get('push/key', answers<{ readonly publicKey: string }>()),
  subscribe: post('push/subscribe', answers<IPushStatusView>(), takes<IPushSubscriptionInput>()),
  unsubscribe: del('push/subscribe', answers<IPushStatusView>(), takes<IPushEndpoint>()),
  clearPush: del('push/subscriptions', answers<IPushStatusView>()),
};
