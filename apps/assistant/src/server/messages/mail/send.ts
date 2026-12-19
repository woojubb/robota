/** Sends the assistant's mails: in its own name where none is given, and never to the account of the check. */
import { sendMail, type IMail, type IOutgoingMail } from '@robota-sdk/service-kit';

import { CHECK_ADDRESS } from '../../directory/people';
import { words } from './index';

export { mailAnswerOf as answerOf } from '@robota-sdk/service-kit';

type TOutgoing = IMail & Partial<Pick<IOutgoingMail, 'senderName' | 'replyTo' | 'headers'>>;

/** Rejects with the mail service's own error. Without a binding nothing is sent. */
export async function handOver(binding: SendEmail | undefined, mail: TOutgoing): Promise<void> {
  if (!binding || mail.to === CHECK_ADDRESS) return;
  await sendMail(binding, { ...mail, senderName: mail.senderName ?? words.en.sender });
}
