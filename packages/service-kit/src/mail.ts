/** A mail as text and html: everything interpolated into html is escaped and every header value is one line. */
import { escapeHtml, oneLine } from './text.js';

export interface IMail {
  to: string;
  from: string;
  subject: string;
  text: string;
  html: string;
}

export interface IMailBlock {
  paragraphs: string[];
  fields?: { label: string; value: string }[];
  after?: string[];
}

function render(block: IMailBlock): { text: string; html: string } {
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

export function buildMail(to: string, from: string, subject: string, block: IMailBlock): IMail {
  return { to: oneLine(to), from: oneLine(from), subject: oneLine(subject), ...render(block) };
}
