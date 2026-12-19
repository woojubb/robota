import type { TLocale, TSpeech } from '../../../shared/contract';
import en from './en.json';
import ko from './ko.json';

const { polite, casual, ...korean } = ko;
const { plain, ...english } = en;
export type TVoice = typeof polite;

/** Clocks, days and spans of time in both languages. */
export const times: Readonly<Record<TLocale, typeof korean>> = { ko: korean, en: english };
/** What is said, in the way the person wants to be spoken to; English has one way. */
export const voices: Readonly<Record<TLocale, Readonly<Record<TSpeech, TVoice>>>> = {
  ko: { polite, casual },
  en: { polite: plain, casual: plain },
};
