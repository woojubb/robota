/** The app's own words in the conversation. `announces`: how a sentence says what is about to be done. */
import type { IProfile } from '../../../shared/contract';
import { voicesOf, type TWords } from '../catalog';
import en from './en.json';
import ko from './ko.json';

const { polite, casual, ...korean } = ko;
const { plain, ...english } = en;
const voices = voicesOf<typeof polite>({ polite, casual }, plain);

export const words: TWords<typeof korean> = { ko: korean, en: english };
export const voiceFor = ({ locale, speech }: Pick<IProfile, 'locale' | 'speech'>) =>
  voices[locale][speech];
