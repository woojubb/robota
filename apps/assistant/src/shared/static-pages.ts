/** The pages outside, built ahead as complete HTML in each language: which there are, and their addresses. */
import { staticPath as pathOf } from '@robota-sdk/service-kit';

import type { TLocale } from './contract';

export const PUBLIC_PAGES = ['landing', 'terms', 'privacy'] as const;
export type TPublicPage = (typeof PUBLIC_PAGES)[number];

/** `missing` answers an unknown address and has none of its own. */
export const UNLISTED_PAGES = ['missing'] as const;
export type TStaticPage = TPublicPage | (typeof UNLISTED_PAGES)[number];

/** The address of a page in one language, or in the one the reader's browser prefers. */
export const staticPath: (page: TPublicPage, locale?: TLocale) => string = pathOf;
