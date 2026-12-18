import { createContext, use } from 'react';

import type { TLocale } from '../../shared/contract';

interface ISite {
  chooseLocale: (locale: TLocale) => void;
  /** Each language named in itself. */
  languageNames: Record<TLocale, string>;
}

export const SiteContext = createContext<ISite | undefined>(undefined);

export function useSite(): ISite {
  const site = use(SiteContext);
  if (!site) throw new Error('Render inside SiteContext');
  return site;
}
