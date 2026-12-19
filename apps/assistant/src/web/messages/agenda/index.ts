import type { TWords } from '../../app/words';
import en from './en.json';
import ko from './ko.json';

export const words: TWords<typeof ko> = { ko, en };
