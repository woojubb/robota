import type { TWords } from '../catalog';
import en from './en.json';
import ko from './ko.json';

export const words: TWords<typeof ko> = { ko, en };
