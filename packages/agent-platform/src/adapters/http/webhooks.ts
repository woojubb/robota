import type { IRecordStorage, TWebhookDelivery } from '../../application/ports.js';
import { WebhookService, type IWebhookServiceOptions } from '../../application/webhooks.js';

/** The header a delivery is signed in: `t=<unix seconds>,v1=<base64url HMAC-SHA-256 of "<t>.<body>">`. */
export const WEBHOOK_SIGNATURE_HEADER = 'robota-signature';

const TIMEOUT_MS = 10_000;

export interface IWebhooksOptions extends IWebhookServiceOptions {
  /**
   * How deliveries leave the host. A deployment on a network with private addresses passes one that
   * refuses them; without it the deployment keeps no webhooks.
   */
  send?: typeof fetch;
}

function httpDelivery(send: typeof fetch): TWebhookDelivery {
  return async ({ url, body, timestamp, signature }) => {
    const response = await send(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [WEBHOOK_SIGNATURE_HEADER]: `t=${timestamp},v1=${signature}`,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.status < 200 || response.status >= 300) return `HTTP ${response.status}`;
    return undefined;
  };
}

/** A host supplies its network policy through the sender. Without one, delivery stays disabled. */
export class Webhooks extends WebhookService {
  constructor(storage: IRecordStorage, { send, ...options }: IWebhooksOptions = {}) {
    super(storage, options, send && httpDelivery(send));
  }
}
