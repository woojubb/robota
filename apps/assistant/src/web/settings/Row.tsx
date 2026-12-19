/** One setting: what it is, what it does now, its control, and whether the last change was kept. */
import { useId, type ReactNode } from 'react';

import { useWords } from '../app/words';
import { words } from '../messages/settings';
import { Problem } from '../actions/attempt';

import './settings.css';

export function Row({
  title,
  note,
  saved = false,
  problem,
  below,
  children,
}: {
  title: string;
  note?: ReactNode;
  saved?: boolean;
  problem?: string | undefined;
  /** What belongs to it and needs the whole width. */
  below?: ReactNode;
  /** Gets the id of the title, which names the control. */
  children: (label: string) => ReactNode;
}) {
  const t = useWords(words);
  const label = useId();
  return (
    <div className="setting" data-place="" tabIndex={-1}>
      <div className="setting-words">
        <p>
          <span id={label}>{title}</span>
          <span className="setting-saved" role="status">
            {saved ? t.saved : ''}
          </span>
        </p>
        {note ? <small>{note}</small> : null}
      </div>
      <div className="setting-control">{children(label)}</div>
      {below ? <div className="setting-below">{below}</div> : null}
      {problem ? (
        <div className="setting-below">
          <Problem text={problem} />
        </div>
      ) : null}
    </div>
  );
}
