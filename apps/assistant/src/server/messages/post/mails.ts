/** The two mails that leave from the assistant's own address: a missed reminder, and a letter somebody approved. */
import { cut, fill, oneLine, renderMail, type IMail } from '@robota-sdk/service-kit';

import type { ILetter, TLocale } from '../../../shared/contract';
import { sayMoment, sayNear, type IClock } from '../times';
import { words } from '.';

/** What the sender of mails needs beside the mail itself. */
export interface IPost extends Omit<IMail, 'from'> {
  /** Where an answer goes, when not to the service. */
  replyTo?: string;
  /** The name beside the service's address. */
  senderName?: string;
  /** For the header with which a mail program offers to stop such mails. */
  stopLink: string;
}

const SUBJECT_CHARS = 80;
const TEXT_CHARS = 4_000;

/** At most `max` characters, with a sign where something was left out. */
export function shortened(text: string, max: number): string {
  const short = cut(text, max);
  return short === text ? text : `${cut(short, max - 1).trimEnd()}…`;
}

/** A letter as one writes it: an empty line before every paragraph but the first. */
const plain = (to: string, subject: string, [first, ...after]: [string, ...string[]]) => ({
  to,
  subject: oneLine(subject),
  ...renderMail({ paragraphs: [first], after }),
});

export function reminderMail(
  input: IClock & {
    to: string;
    text: string;
    at: number;
    now: number;
    page: string;
    stopLink: string;
  },
): IPost {
  const { reminder } = words[input.locale];
  const subject = fill(reminder.subject, {
    time: sayNear(input.at, input.now, input),
    text: shortened(oneLine(input.text), SUBJECT_CHARS),
  });
  return {
    ...plain(input.to, subject, [
      fill(reminder.set, { moment: sayMoment(input.at, input) }),
      shortened(input.text, TEXT_CHARS),
      reminder.why,
      fill(reminder.open, { link: input.page }),
      fill(reminder.stop, { link: input.stopLink }),
    ]),
    stopLink: input.stopLink,
  };
}

export function letterMail(input: {
  letter: ILetter;
  from: { email: string; name?: string };
  locale: TLocale;
  stopLink: string;
}): IPost {
  const { letter } = words[input.locale];
  const { email, name } = input.from;
  const from = name
    ? fill(letter.from, { name, address: email })
    : fill(letter.fromAddress, { address: email });
  return {
    ...plain(input.letter.to, input.letter.subject, [
      from,
      input.letter.body,
      fill(letter.stop, { link: input.stopLink }),
    ]),
    replyTo: email,
    ...(name ? { senderName: fill(letter.sender, { name }) } : {}),
    stopLink: input.stopLink,
  };
}
