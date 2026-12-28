import { useEffect } from 'react';

import type { TLocale } from '../../shared/contract';
import { staticPath } from '../../shared/static-pages';
import en from '../messages/legal/en.json';
import ko from '../messages/legal/ko.json';
import { useWords } from '../words';
import { Link } from './Link';

type TDocumentName = 'terms' | 'privacy';
interface ILegalDocument {
  updated?: string;
  title: string;
  intro: string;
  sections: { heading: string; paragraphs?: string[]; items?: string[] }[];
}
interface ILegalTexts extends Record<TDocumentName, ILegalDocument> {
  updated: string;
  other: string;
}
export const LEGAL_TEXTS: Record<TLocale, ILegalTexts> = { en, ko };

export default function LegalPage({ name }: { name: TDocumentName }) {
  const { locale, t } = useWords();
  const texts = LEGAL_TEXTS[locale];
  const document_ = texts[name];
  const other: TDocumentName = name === 'terms' ? 'privacy' : 'terms';
  useEffect(() => {
    document.title = `${document_.title} · ${t('common.brand')}`;
  }, [document_, t]);
  return (
    <main id="content" tabIndex={-1} className="page legal">
      <h1>{document_.title}</h1>
      <p className="legal-date">{document_.updated ?? texts.updated}</p>
      <p className="legal-intro">{document_.intro}</p>
      {document_.sections.map(({ heading, paragraphs = [], items = [] }) => (
        <section key={heading}>
          <h2>{heading}</h2>
          <div>
            {paragraphs.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
            {items.length > 0 && (
              <ul>
                {items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
          </div>
        </section>
      ))}
      <p className="legal-other">
        {texts.other}: <Link href={staticPath(other, locale)}>{texts[other].title}</Link>
      </p>
    </main>
  );
}
