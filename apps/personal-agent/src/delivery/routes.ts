/**
 * The delivery's routes. Each body is read by the object it is for, which refuses it in words that name
 * no address, whole when any part is not valid; the route only hands it over.
 */
import { badRequest } from '../base/kernel/fields.js';
import { DeliveryRefusedError } from './policy.js';

import type { THandlers } from '../base/contract/route.js';
import type { DELIVERY_ROUTES, IPushStatusView } from './contract.js';
import type { IPushSubscriptions } from './node/push-subscriptions.js';
import type { IVapid } from './node/vapid.js';
import type { NotificationAddress } from './notification-address.js';
import type { BrowserOutbox } from './page-outbox.js';
import type { QuestionDelivery } from './question-delivery.js';

export interface IDeliveryRoutesOptions {
  /** The person's delivery limits: only their own request, through these routes, reads or changes them. */
  readonly delivery: QuestionDelivery;
  /** The person's notification address: the page sets, clears and tests it, and never reads it back. */
  readonly notificationAddress: NotificationAddress;
  /** What the open page fetches to show the person; fetching it is what shows a page is open. */
  readonly notifications: BrowserOutbox;
  /** The key a browser subscribes with. */
  readonly vapid: IVapid;
  /** The browsers the person asked to be notified in while the page is closed: only a count is ever returned. */
  readonly subscriptions: IPushSubscriptions;
}

const isObject = (body: unknown): body is Record<string, unknown> =>
  typeof body === 'object' && body !== null && !Array.isArray(body);

export function createDeliveryRoutes({
  delivery,
  notificationAddress,
  notifications,
  vapid,
  subscriptions,
}: IDeliveryRoutesOptions): THandlers<typeof DELIVERY_ROUTES> {
  const status = (): IPushStatusView => ({ subscribed: subscriptions.count(), supported: true });
  return {
    status: { run: async () => await delivery.status() },
    save: {
      input: (raw) => raw as never,
      async run({ input }) {
        await delivery.updateSettings(input);
        return await delivery.status();
      },
    },
    // The notification address may carry a token: every answer here is its host and format, never itself.
    webhook: { run: async () => await notificationAddress.view() },
    saveWebhook: {
      input: (raw) => raw as never,
      run: async ({ input }) => await notificationAddress.set(input),
    },
    removeWebhook: { run: async () => await notificationAddress.clear() },
    testWebhook: {
      async run() {
        await notificationAddress.test();
        return { ok: true as const };
      },
    },
    notifications: {
      input(raw) {
        const after = (raw as URLSearchParams).get('after');
        if (after !== null && !/^\d{1,15}$/u.test(after))
          throw badRequest('after must be a whole number');
        return after === null ? {} : { after: Number(after) };
      },
      run: async ({ input }) => notifications.poll(input.after),
    },
    pushStatus: { run: async () => status() },
    checkPush: {
      input(raw) {
        if (!isObject(raw)) throw new DeliveryRefusedError('Name the browser to check');
        return raw as { endpoint?: string };
      },
      run: async ({ input }) => ({ ...status(), current: subscriptions.has(input.endpoint) }),
    },
    pushKey: { run: async () => ({ publicKey: (await vapid.keys()).publicKey }) },
    subscribe: {
      input: (raw) => raw as never,
      async run({ input }) {
        // A subscription belongs to the key it was made with, so the key exists before one is kept: a key
        // made after it would find the subscription bound to nothing and forget it.
        await vapid.keys();
        await subscriptions.add(input);
        return status();
      },
    },
    unsubscribe: {
      input(raw) {
        if (!isObject(raw)) throw new DeliveryRefusedError('Name the push address to stop');
        return raw as never;
      },
      async run({ input }) {
        subscriptions.remove(input.endpoint);
        return status();
      },
    },
    clearPush: {
      async run() {
        subscriptions.clear();
        return status();
      },
    },
  };
}
