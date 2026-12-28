import { browserAddress, pageAddress } from '@robota-sdk/agent-platform-robota/contract';

import type { IBrowserFrame } from '../../shared/contract';

// Only in a person's browser, allow these conventional destinations by name. Never authorize a
// renderer visit with a handoff address.
const LOCAL_STEP = /^(?:auth|log[-_]?in|sign[-_]?in|check[-_]?out|pay(?:ments?)?|forms?)$/iu;
const QUERY = new Set(['client', 'lang', 'locale', 'page', 'q', 'query', 's', 'search', 'keyword']);

export function checkedAddress(raw: string): URL | undefined {
  if (raw.length > 1024 || !/^https:\/\/[a-z0-9.-]+(?:\/[^#\\\s]*)?$/iu.test(raw)) return;
  const url = pageAddress(raw);
  const address = raw.replace(/^https:\/\/[^/]+/iu, (origin) => origin.toLowerCase());
  if (!url || (url.href !== address && url.origin !== address)) return;
  for (const [name, value] of url.searchParams) {
    if (!QUERY.has(name) || !/^[\p{L}\p{M}\p{N} ._-]{1,120}$/u.test(value)) return;
  }
  if (browserAddress(raw)) return url;
  // Apply the public policy to everything except an explicit local-only subdomain or path segment.
  // Only the person's original address can ever be displayed or opened.
  const labels = url.hostname.split('.');
  if (labels.length > 2 && LOCAL_STEP.test(labels[0] ?? '')) labels.shift();
  const path = url.pathname
    .split('/')
    .filter((part) => !LOCAL_STEP.test(part.replace(/\.(?:html|php)$/iu, '')))
    .join('/');
  return browserAddress('https://' + labels.join('.') + (path || '/') + url.search)
    ? url
    : undefined;
}

/** Keep the exact, single address that was typed. Do not build links from partial URLs. */
export function writtenDestination(text: string): URL | undefined {
  const words = text.split(/\s+/u).filter((word) => /^https?:\/\//iu.test(word));
  return words.length === 1 && words[0] ? checkedAddress(words[0]) : undefined;
}

export function previewDestination(frame: IBrowserFrame): URL | undefined {
  if (!frame.url || !browserAddress(frame.url)) return;
  const url = checkedAddress(frame.url);
  return url?.hostname === frame.site ? url : undefined;
}
