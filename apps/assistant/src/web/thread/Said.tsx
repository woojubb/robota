/** What the assistant said, as paragraphs, lists and links; never as markup. */
import { Fragment, useMemo } from 'react';

import { readBlocks, safeAddress, siteOf, type TInline } from './reading';

/** Opens beside this page and tells the other site nothing about where it was opened from. */
export function OutLink({ href, name }: { href: string; name?: string }) {
  const url = safeAddress(href);
  // Each apart, so that no mark in a name can turn the address beside it.
  if (!url) return <bdi>{name ?? href}</bdi>;
  return (
    <a href={href} target="_blank" rel="noreferrer noopener">
      <bdi>{name ?? href}</bdi>
      {name ? (
        <span className="site">
          {' '}
          <bdi>{siteOf(url)}</bdi>
        </span>
      ) : null}
    </a>
  );
}

function Inline({ parts }: { parts: readonly TInline[] }) {
  return parts.map((part, index) => {
    if (typeof part === 'string') return <Fragment key={index}>{part}</Fragment>;
    return <OutLink key={index} {...part} />;
  });
}

export function Said({ text }: { text: string }) {
  const blocks = useMemo(() => readBlocks(text), [text]);
  return (
    <div className="said">
      {blocks.map((block, index) => {
        if (block.kind === 'paragraph')
          return (
            <p key={index}>
              {block.lines.map((line, at) => (
                <Fragment key={at}>
                  {at > 0 ? <br /> : null}
                  <Inline parts={line} />
                </Fragment>
              ))}
            </p>
          );
        const items = block.items.map((item, at) => (
          <li key={at}>
            <Inline parts={item} />
          </li>
        ));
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
