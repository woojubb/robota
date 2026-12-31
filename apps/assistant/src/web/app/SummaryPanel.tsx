import { useId, type ReactNode } from 'react';

import { Icon } from '../ui';
import { addressOf } from './address';

/** Summaries link to the full list, with the section title announced alongside the link. */
export function SummaryPanel({
  name,
  title,
  link,
  children,
}: {
  name: 'agenda' | 'memory';
  title: string;
  link: string;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <section
      className={`summary-panel ${name}-panel`}
      aria-labelledby={heading}
      data-place=""
      tabIndex={-1}
    >
      <header>
        <h2 id={heading}>
          <Icon name={name} />
          {title}
        </h2>
        <a
          className="pd-action"
          data-pd-variant="quiet"
          data-pd-size="small"
          href={addressOf(name)}
          aria-describedby={heading}
        >
          {link}
        </a>
      </header>
      {children}
    </section>
  );
}
