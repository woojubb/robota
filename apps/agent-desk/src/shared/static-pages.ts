/** The public pages, built as complete HTML in each language, so they read before any script runs. */
import { staticPath as pathOf } from '@robota-sdk/service-kit';

import type { TLocale } from './contract';

export const STATIC_PAGES = ['landing', 'terms', 'privacy'] as const;
export type TStaticPage = (typeof STATIC_PAGES)[number];

/** The address of a page, in a language of its own or in the reader's. */
export const staticPath: (page: TStaticPage, locale?: TLocale) => string = pathOf;
