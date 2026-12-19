/** The language of somebody whose choice is not known: the browser's, where it names one of ours. */
import type { ILanguageChoice } from '@robota-sdk/service-kit';

import { LOCALES, type TLocale } from '../shared/contract';

/** Korean is the service's first language, for a browser that names none; one that names others gets English. */
export const LANGUAGE: ILanguageChoice<TLocale> = { locales: LOCALES, other: 'en', none: 'ko' };
