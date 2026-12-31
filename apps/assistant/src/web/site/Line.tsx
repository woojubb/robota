/** The line of time, the one drawing of these pages: solid where it has been, dashed where it will go. */
import type { ReactNode } from 'react';

export function Line({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ol className="line" aria-label={label}>
      {children}
    </ol>
  );
}

/** `due`: the assistant speaks up by itself, or waits for an answer. `now`: where one writes. */
export function Moment({
  time,
  state = 'past',
  children,
}: {
  /** Left out where it is the time of the one before. */
  time?: string;
  state?: 'past' | 'due' | 'now' | 'next';
  children: ReactNode;
}) {
  return (
    <li className="moment" data-state={state}>
      <span className="moment-time">{time}</span>
      <div className="moment-body">{children}</div>
    </li>
  );
}

export const Said = ({ children }: { children: ReactNode }) => <p className="said">{children}</p>;

/** Looks like a button of the application and is none: these are pictures of its screens. */
export const Drawn = ({
  children,
  kind = 'plain',
}: {
  children: ReactNode;
  kind?: 'plain' | 'main' | 'now' | 'quiet';
}) => (
  <span className="pd-action drawn" data-kind={kind} data-pd-variant={kind === 'quiet' ? 'quiet' : undefined}>
    {children}
  </span>
);
