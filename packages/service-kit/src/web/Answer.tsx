/** Text somebody else wrote, as paragraphs, lists and links; never as markup. */
import { Fragment, useMemo } from 'react';

import { readBlocks, safeAddress, siteOf, type IMarks, type TInline } from './reading.js';

interface ILinkLook {
  /** The class of the site, which stands beside a link that has a name. */
  siteClass?: string | undefined;
}

/** Opens beside the page, tells the other site nothing about it and vouches for nothing there. */
export function OutLink({ href, name, siteClass }: ILinkLook & { href: string; name?: string }) {
  const url = safeAddress(href);
  // Each apart, so that no mark in a name can turn the address beside it.
  if (!url) return <bdi>{name ?? href}</bdi>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc">
      <bdi>{name ?? href}</bdi>
      {name ? (
        <span className={siteClass}>
          {' '}
          <bdi>{siteOf(url)}</bdi>
        </span>
      ) : null}
    </a>
  );
}

function Inline({ parts, siteClass }: ILinkLook & { parts: readonly TInline[] }) {
  return parts.map((part, index) => {
    if (typeof part === 'string') return <Fragment key={index}>{part}</Fragment>;
    if ('href' in part) return <OutLink key={index} {...part} siteClass={siteClass} />;
    return (
      <strong key={index}>
        <Inline parts={part.strong} siteClass={siteClass} />
      </strong>
    );
  });
}

export function Answer({
  text,
  className,
  siteClass,
  bold,
  named,
}: ILinkLook & IMarks & { text: string; className?: string }) {
  const blocks = useMemo(() => readBlocks(text, { bold, named }), [text, bold, named]);
  const inline = (parts: readonly TInline[]) => <Inline parts={parts} siteClass={siteClass} />;
  return (
    <div className={className}>
      {blocks.map((block, index) => {
        if (block.kind === 'paragraph')
          return (
            <p key={index}>
              {block.lines.map((line, at) => (
                <Fragment key={at}>
                  {at > 0 ? <br /> : null}
                  {inline(line)}
                </Fragment>
              ))}
            </p>
          );
        const items = block.items.map((item, at) => <li key={at}>{inline(item)}</li>);
        return block.ordered ? (
          <ol key={index} start={block.start}>
            {items}
          </ol>
        ) : (
          <ul key={index}>{items}</ul>
        );
      })}
    </div>
  );
}
