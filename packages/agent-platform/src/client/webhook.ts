import { webhookSignature } from '../contracts/webhook-signature.js';

/** Compares in time that does not depend on where the strings differ. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

/**
 * Checks a webhook delivery on the receiving side: the `robota-signature` header must carry a `v1`
 * signature of `"<t>.<body>"` under the webhook's secret, made within `toleranceSeconds` of now, so a
 * captured delivery cannot be replayed later. Pass the raw body exactly as received.
 */
export async function verifyWebhookSignature(
  secret: string,
  header: string | null | undefined,
  body: string,
  options: { toleranceSeconds?: number; now?: () => Date } = {},
): Promise<boolean> {
  if (!header) return false;
  const parts = new Map(
    header.split(',').map((part) => {
      const at = part.indexOf('=');
      return [part.slice(0, at).trim(), part.slice(at + 1).trim()] as const;
    }),
  );
  const t = Number(parts.get('t'));
  const given = parts.get('v1');
  if (!Number.isInteger(t) || !given) return false;
  const now = Math.floor((options.now ?? (() => new Date()))().getTime() / 1000);
  if (Math.abs(now - t) > (options.toleranceSeconds ?? 300)) return false;
  return sameText(given, await webhookSignature(secret, t, body));
}
