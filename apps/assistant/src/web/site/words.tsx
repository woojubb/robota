/** The words of the pages outside, and how a link gets into the middle of a sentence. */
import { Fragment, type ReactNode } from 'react';

import { CallError } from '../app/client';
import { useWords, type TWords } from '../app/words';
import en from '../messages/site/en.json';
import ko from '../messages/site/ko.json';

export const siteWords: TWords<typeof ko> = { ko, en };
export const useSiteWords = () => useWords(siteWords);

/** Where people write to; the same address as in the terms and the privacy text. */
const CONTACT = 'contact@robota.io';
export const ContactLink = ({ children = CONTACT }: { children?: ReactNode }) => (
  <a href={`mailto:${CONTACT}`}>{children}</a>
);

/** Fills `{name}` with something that is not only text. */
export function Filled({ text, parts }: { text: string; parts: Record<string, ReactNode> }) {
  return text
    .split(/\{(\w+)\}/u)
    .map((piece, index) => (
      <Fragment key={index}>{index % 2 ? (parts[piece] ?? `{${piece}}`) : piece}</Fragment>
    ));
}

/** What can be said to be wrong while signing in. A refusal without words of its own is a fault of ours. */
export type TWrong = keyof typeof ko.signIn.wrong;
export function wrongOf(error: unknown): TWrong {
  const code = error instanceof CallError ? error.code : 'unavailable';
  return code in ko.signIn.wrong ? (code as TWrong) : 'unavailable';
}
