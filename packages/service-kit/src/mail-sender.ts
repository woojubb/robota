/** Hands a mail to the mail service behind a Worker's binding, and says what is known of it afterwards. */
import { errorKind } from './http/frame.js';
import type { IMail } from './mail.js';
import { within } from './within.js';

export interface IOutgoingMail extends Omit<IMail, 'html'> {
  html?: string;
  /** The name beside the address it comes from. */
  senderName: string;
  /** Where an answer goes, when not to the sender. */
  replyTo?: string;
  headers?: Record<string, string>;
}

/** What it needs of the binding, spelled out so nothing here depends on the types of a runtime. */
export interface IMailBinding {
  send(
    mail: Omit<IOutgoingMail, 'from' | 'senderName'> & { from: { email: string; name: string } },
  ): Promise<unknown>;
}

const SEND_LIMIT_MS = 20_000;

/** Rejects with the service's own error, or when it did not answer in time. */
export async function sendMail(binding: IMailBinding, mail: IOutgoingMail): Promise<void> {
  const { from, senderName, to, subject, text, html, replyTo, headers } = mail;
  await within(
    SEND_LIMIT_MS,
    binding.send({
      to,
      from: { email: from, name: senderName },
      subject,
      text,
      ...(html === undefined ? {} : { html }),
      ...(replyTo ? { replyTo } : {}),
      ...(headers ? { headers } : {}),
    }),
  );
}

/** What became of a mail: `refused` is final, `later` may be tried again, `unknown` may have gone out. */
export type TMailAnswer = 'taken' | 'refused' | 'later' | 'unknown';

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
export function mailAnswerOf(error: unknown): Exclude<TMailAnswer, 'taken'> {
  const kind = errorKind(error);
  if (LATER.has(kind)) return 'later';
  // Without a code of the service it is the call that was malformed, and nothing was handed over.
  if (error instanceof TypeError && !('code' in error)) return 'refused';
  return REFUSED.test(kind) ? 'refused' : 'unknown';
}

/** The recipient itself was refused: the address is no good, not the service. */
export const recipientRefused = (error: unknown): boolean =>
  /^E_(?:RECIPIENT|VALIDATION|FIELD)/u.test(errorKind(error));
