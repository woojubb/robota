import { useEffect, useId, useRef, type ReactNode } from 'react';

import type { TAccent } from '../../shared/contract';
import type { TFailure } from '../api';
import { useChatWords } from '../words';
import { Icon } from './Icon';

/** The first character of a name, as on a nameplate. */
export function Monogram({ name, accent }: { name: string; accent?: TAccent }) {
  return (
    <span className="monogram" aria-hidden="true" data-accent={accent}>
      {[...name.trim()][0]?.toUpperCase() ?? ''}
    </span>
  );
}

interface IProblemProps {
  failure?: TFailure;
  /** When it was refused, for one that ends by itself. */
  at?: number;
  children?: ReactNode;
}

/** A refusal in plain words, with what to do next; announced when it appears. */
export function Problem({ failure, at, children }: IProblemProps) {
  const words = useChatWords();
  return (
    <p className="problem" role="alert">
      <Icon name="alert" />
      <span>{failure ? words.failure(failure, at) : children}</span>
    </p>
  );
}

interface IWindowProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  /** Beside the title, before the close button. */
  action?: ReactNode;
}

/**
 * A window over the page: the browser keeps the focus inside and gives it back. Only the page closes it.
 * React hands what happens in a window to the one around it, so each looks at its own.
 */
export function Window({ title, onClose, children, className, action }: IWindowProps) {
  const { t } = useChatWords();
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby={heading}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        // The browser's own answer can be refused only once; after that it closes the window by itself.
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onClose={(event) => {
        // Some other way back, such as a phone's own, closed it without asking.
        if (event.target !== event.currentTarget || event.currentTarget.open) return;
        event.currentTarget.showModal();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && isOutside(event.currentTarget, event))
          onClose();
      }}
    >
      <div className="dialog-head">
        <h2 id={heading}>{title}</h2>
        <div className="dialog-tools">
          {action}
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <Icon name="close" />
          </button>
        </div>
      </div>
      {children}
    </dialog>
  );
}

interface IAskProps {
  title: string;
  text: ReactNode;
  stay: string;
  go: string;
  onStay: () => void;
  onGo: () => void;
  pending?: boolean;
  failure?: TFailure;
}

/** Asks before something is lost; staying is the first choice. */
export function Ask({ title, text, stay, go, onStay, onGo, pending, failure }: IAskProps) {
  return (
    <Window title={title} onClose={onStay}>
      <div className="form">
        <p>{text}</p>
        {failure && <Problem failure={failure} />}
        <div className="actions">
          <button type="button" className="button" onClick={onStay}>
            {stay}
          </button>
          <button type="button" className="button danger" disabled={pending} onClick={onGo}>
            {go}
          </button>
        </div>
      </div>
    </Window>
  );
}

function isOutside(element: Element, { clientX, clientY }: { clientX: number; clientY: number }) {
  const box = element.getBoundingClientRect();
  return clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom;
}

interface IFieldProps {
  label: string;
  hint?: ReactNode;
  /** Shown under the input, in place of nothing: how much is left, or what is wrong. */
  note?: ReactNode;
  children: (props: { id: string; 'aria-describedby'?: string }) => ReactNode;
}

export function Field({ label, hint, note, children }: IFieldProps) {
  const id = useId();
  const described = [hint ? `${id}-hint` : '', note ? `${id}-note` : ''].filter(Boolean).join(' ');
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <span className="hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
      {children({ id, 'aria-describedby': described || undefined })}
      {note && <div id={`${id}-note`}>{note}</div>}
    </div>
  );
}

/** The bounds count characters the way people do, so a flag or a rare syllable is one. */
export const lengthOf = (text: string) => [...text].length;
