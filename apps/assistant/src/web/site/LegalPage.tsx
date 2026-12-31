/** The terms and the privacy text, with the amounts the service keeps to filled in. */
import { LIMITS } from '../../shared/contract';
import { staticPath } from '../../shared/static-pages';
import { BRAVE_TERMS } from '../app/temporary-terms';
import { fill, useLocale, useWords, type TWords } from '../app/words';
import en from '../messages/legal/en.json';
import ko from '../messages/legal/ko.json';
import { Frame } from './Frame';

export type TLegalName = 'terms' | 'privacy';
interface ILegalText {
  updated: string;
  title: string;
  intro: string;
  sections: { heading: string; paragraphs?: string[]; items?: string[]; after?: string; restrictions?: string }[];
}
export const legalWords: TWords<
  Record<TLegalName, ILegalText> & { other: string }
> = { ko, en };

export function LegalPage({ name }: { name: TLegalName }) {
  const words = useWords(legalWords);
  const locale = useLocale();
  const { updated, title, intro, sections } = words[name];
  const other = name === 'terms' ? 'privacy' : 'terms';
  return (
    <Frame page={name}>
      <article className="legal page">
        <h1>{title}</h1>
        <p className="lede">{intro}</p>
        <p className="note">{updated}</p>
        {sections.map(({ heading, paragraphs = [], items = [], after, restrictions }) => (
          <section key={heading}>
            <h2>{heading}</h2>
            <div>
              {paragraphs.map((paragraph) => (
                <p key={paragraph}>{fill(paragraph, LIMITS)}</p>
              ))}
              {items.length > 0 ? (
                <ul>
                  {items.map((item) => (
                    <li key={item}>{fill(item, LIMITS)}</li>
                  ))}
                </ul>
              ) : null}
              {restrictions ? <p><a href={BRAVE_TERMS} rel="noreferrer">{restrictions}</a></p> : null}
              {after ? <p>{after}</p> : null}
            </div>
          </section>
        ))}
        <p>
          {words.other} <a href={staticPath(other, locale)}>{words[other].title}</a>
        </p>
      </article>
    </Frame>
  );
}
