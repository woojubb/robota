/** Hands a mail to the mail service, and says what is known of it afterwards. */
import { errorKind, type IMail } from '@robota-sdk/service-kit';

import { CHECK_ADDRESS } from '../../directory/people';
import { within } from '../../directory/within';
import type { TMailAnswer } from '../../person/ports';
import { words } from './index';

export interface IOutgoing extends IMail {
  /** The name beside the address; the service's own when nothing is given. */
  senderName?: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

const SEND_LIMIT_MS = 20_000;

/** The service has no room or is not ready yet; nothing has left. */
const LATER = new Set([
  'E_RATE_LIMIT_EXCEEDED',
  'E_DAILY_LIMIT_EXCEEDED',
  'E_EMAIL_SENDING_NOT_READY',
]);
/** It names what it does not take: the recipient, the content, or us as the sender. Nothing has left. */
const REFUSED =
  /^E_(?:VALIDATION|FIELD|TOO_MANY|SENDER|RECIPIENT|ACCOUNT_SUSPENDED|CONTENT|HEADERS?)(?:_|$)/u;

/** Anything else, an answer that never came among it, leaves open whether the mail went out. */
export function answerOf(error: unknown): TMailAnswer {
  const kind = errorKind(error);
  if (LATER.has(kind)) return 'later';
  // Without a code of the service it is the call that was malformed, and nothing was handed over.
  if (error instanceof TypeError && !('code' in error)) return 'refused';
  return REFUSED.test(kind) ? 'refused' : 'unknown';
}

/** Rejects with the service's own error. Without a binding, and to the check's address, nothing is sent. */
export async function handOver(binding: SendEmail | undefined, mail: IOutgoing): Promise<void> {
  if (!binding || mail.to === CHECK_ADDRESS) return;
  const { to, from, senderName, subject, text, html, replyTo, headers } = mail;
  await within(
    SEND_LIMIT_MS,
    binding.send({
      to,
      from: { email: from, name: senderName ?? words.en.sender },
      subject,
      text,
      html,
      ...(replyTo ? { replyTo } : {}),
      ...(headers ? { headers } : {}),
    }),
  );
}
