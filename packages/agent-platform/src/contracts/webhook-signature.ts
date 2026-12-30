import { hmacSign } from '../kernel/ids.js';

/** Both endpoints sign the timestamp and the original, unparsed body. */
export function webhookSignature(secret: string, timestamp: number, body: string): Promise<string> {
  return hmacSign(secret, `${timestamp}.${body}`);
}
