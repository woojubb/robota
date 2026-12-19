/** Words that reach people outside the conversation, and the app's own sentences about what was approved. */
import type { TWords } from '../catalog';
import en from './en.json';
import ko from './ko.json';

export const words: TWords<typeof ko> = { ko, en };
