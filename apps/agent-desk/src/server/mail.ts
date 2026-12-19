/**
 * The messages the service sends: the sign-in code, a left message to its owner, an abuse report to the
 * operator. Each is written in the recipient's language as text and html; everything interpolated into
 * html is escaped and every header value is one line.
 */
import type { TLocale } from '../shared/contract';
import { catalog } from './messages';
import { escapeHtml, fill, oneLine } from './text';

export interface IMail {
  to: string;
  from: string;
  subject: string;
  text: string;
  html: string;
}

interface IBlock {
  paragraphs: string[];
  fields?: { label: string; value: string }[];
  after?: string[];
}

function render(block: IBlock): { text: string; html: string } {
  const lines = [...block.paragraphs];
  const html = block.paragraphs.map((line) => `<p>${escapeHtml(line)}</p>`);
  for (const field of block.fields ?? []) {
    lines.push('', `${field.label}:`, field.value);
    html.push(
      `<p><strong>${escapeHtml(field.label)}</strong><br>${escapeHtml(field.value).replace(/\n/gu, '<br>')}</p>`,
    );
  }
  for (const line of block.after ?? []) {
    lines.push('', line);
    html.push(`<p>${escapeHtml(line)}</p>`);
  }
  return {
    text: lines.join('\n'),
    html: `<!doctype html><html><body style="font-family:sans-serif;line-height:1.5">${html.join('')}</body></html>`,
  };
}

function build(to: string, from: string, subject: string, block: IBlock): IMail {
  return { to: oneLine(to), from: oneLine(from), subject: oneLine(subject), ...render(block) };
}

export function composeCode(input: {
  to: string;
  from: string;
  code: string;
  locale: TLocale;
}): IMail {
  const words = catalog(input.locale).mail.code;
  return build(input.to, input.from, fill(words.subject, { code: input.code }), {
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
  return build(input.to, input.from, fill(words.subject, { agent }), {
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
  return build(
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
  return build(input.to, input.from, fill(words.subject, { cause }), {
    paragraphs: [fill(words.intro, { cause })],
    after: [words.how],
  });
}
