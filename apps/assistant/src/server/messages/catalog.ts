import type { TLocale } from '../../shared/contract';

/** The words of one section in both languages; the Korean file says which words there are. */
export type TWords<T> = Readonly<Record<TLocale, T>>;
