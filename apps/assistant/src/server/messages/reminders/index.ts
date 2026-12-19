import { voicesOf, type TWords } from '../catalog';
import en from './en.json';
import ko from './ko.json';

const { polite, casual, ...korean } = ko;
const { plain, ...english } = en;
export type TVoice = typeof polite;

/** Days and spans of time in both languages. */
export const times: TWords<typeof korean> = { ko: korean, en: english };
export const voices = voicesOf<TVoice>({ polite, casual }, plain);
