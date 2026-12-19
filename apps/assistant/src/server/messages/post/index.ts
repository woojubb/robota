/** Words that reach people outside the conversation, and the app's own sentences about what was approved. */
import type { IProfile } from '../../../shared/contract';
import { voicesOf, type TWords } from '../catalog';
import en from './en.json';
import ko from './ko.json';

const { receipt: koreanReceipt, ...korean } = ko;
const { receipt: englishReceipt, ...english } = en;
export type TReceipt = typeof koreanReceipt.polite;
const receipts = voicesOf<TReceipt>(koreanReceipt, englishReceipt.plain);

export const words: TWords<typeof korean> = { ko: korean, en: english };
/** What is said once something was decided, in the way the person is spoken to. */
export const receiptsFor = ({ locale, speech }: Pick<IProfile, 'locale' | 'speech'>): TReceipt =>
  receipts[locale][speech];
