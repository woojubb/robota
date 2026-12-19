/**
 * The messages the service sends: the sign-in code, a left message to its owner, an abuse report to the
 * operator. Each is written in the recipient's language.
 */
import { buildMail, fill, oneLine, type IMail } from '@robota-sdk/service-kit';

import type { TLocale } from '../shared/contract';
import { catalog } from './messages';

export function composeCode(input: {
  to: string;
  from: string;
  code: string;
  locale: TLocale;
}): IMail {
  const words = catalog(input.locale).mail.code;
  return buildMail(input.to, input.from, fill(words.subject, { code: input.code }), {
    paragraphs: [words.intro, input.code],
    after: [words.validity],
  });
}

export function composeNotice(input: {
  to: string;
  from: string;
  locale: TLocale;
  agent: string;
  url: string;
  name: string;
  contact: string;
  note: string;
}): IMail {
  const words = catalog(input.locale).mail.notice;
  const agent = oneLine(input.agent);
  return buildMail(input.to, input.from, fill(words.subject, { agent }), {
    paragraphs: [fill(words.intro, { agent })],
    fields: [
      { label: words.name, value: input.name },
      { label: words.contact, value: input.contact },
      { label: words.note, value: input.note },
    ],
    after: [fill(words.outro, { url: input.url })],
  });
}

export function composeReport(input: {
  to: string;
  from: string;
  slug: string;
  url: string;
  ownerId: string;
  reason: string;
  detail: string;
  /** More reports about the agent wait in the list: this is the last mail of the day for it. */
  more?: boolean;
}): IMail {
  const words = catalog('en').mail.report;
  return buildMail(
    input.to,
    input.from,
    fill(words.subject, { slug: input.slug, reason: input.reason }),
    {
      paragraphs: [fill(words.intro, { url: input.url, owner: input.ownerId })],
      fields: [
        { label: words.reason, value: input.reason },
        { label: words.detail, value: input.detail },
      ],
      after: input.more ? [words.how, words.more] : [words.how],
    },
  );
}

/** To the operator: answers keep failing for a cause that is not the visitors'. */
export function composeIncident(input: { to: string; from: string; cause: string }): IMail {
  const words = catalog('en').mail.incident;
  const cause = oneLine(input.cause);
  return buildMail(input.to, input.from, fill(words.subject, { cause }), {
    paragraphs: [fill(words.intro, { cause })],
    after: [words.how],
  });
}
