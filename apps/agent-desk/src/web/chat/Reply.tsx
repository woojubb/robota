import { Fragment, useMemo } from 'react';

import { readBlocks, type TInline } from './reply-blocks';

function Inline({ parts }: { parts: TInline[] }) {
  return parts.map((part, index) => {
    if (typeof part === 'string') return <Fragment key={index}>{part}</Fragment>;
    if ('strong' in part)
      return (
        <strong key={index}>
          <Inline parts={part.strong} />
        </strong>
      );
    return (
      <a key={index} href={part.href} target="_blank" rel="noopener noreferrer nofollow ugc">
        {part.href}
      </a>
    );
  });
}

/** Text somebody else wrote, as paragraphs, lists and links; never as markup. */
export function Reply({ text }: { text: string }) {
  const blocks = useMemo(() => readBlocks(text), [text]);
  return (
    <div className="reply">
      {blocks.map((block, index) => {
        if (block.kind === 'paragraph')
          return (
            <p key={index}>
              {block.lines.map((line, lineIndex) => (
                <Fragment key={lineIndex}>
                  {lineIndex > 0 && <br />}
                  <Inline parts={line} />
                </Fragment>
              ))}
            </p>
          );
        const items = block.items.map((item, itemIndex) => (
          <li key={itemIndex}>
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
