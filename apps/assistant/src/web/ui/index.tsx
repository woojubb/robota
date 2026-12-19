/** The small parts every screen is made of. */
import {
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';

import './ui.css';

export { Icon } from './Icon';

/** `main`: the one step that leads on. `now`: answers something the assistant asked. */
export type TButtonKind = 'plain' | 'main' | 'now' | 'quiet' | 'danger';

export function Button({
  kind = 'plain',
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: TButtonKind }) {
  return <button {...rest} type={type} className="button" data-kind={kind} />;
}

interface IFieldProps {
  label: string;
  note?: string;
  /** What is wrong with what was typed. */
  wrong?: string;
}

function Field({
  label,
  note,
  wrong,
  children,
}: IFieldProps & { children: (describedBy: string | undefined) => ReactNode }) {
  const id = useId();
  const said = wrong ?? note;
  return (
    <label className="field">
      <span>{label}</span>
      {children(said ? id : undefined)}
      {said ? (
        <small id={id} role={wrong ? 'alert' : undefined} data-wrong={wrong ? '' : undefined}>
          {said}
        </small>
      ) : null}
    </label>
  );
}

export function TextField({
  label,
  note,
  wrong,
  ...rest
}: IFieldProps & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <Field label={label} {...(note ? { note } : {})} {...(wrong ? { wrong } : {})}>
      {(describedBy) => (
        <input
          {...rest}
          className="input"
          aria-invalid={wrong ? true : undefined}
          aria-describedby={describedBy}
        />
      )}
    </Field>
  );
}

export function TextArea({
  label,
  note,
  wrong,
  ...rest
}: IFieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <Field label={label} {...(note ? { note } : {})} {...(wrong ? { wrong } : {})}>
      {(describedBy) => (
        <textarea
          {...rest}
          className="input"
          aria-invalid={wrong ? true : undefined}
          aria-describedby={describedBy}
        />
      )}
    </Field>
  );
}

/** Named by the element `labelledBy` points at. */
export function Switch({
  on,
  labelledBy,
  onChange,
  disabled,
}: {
  on: boolean;
  labelledBy: string;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      aria-checked={on}
      aria-labelledby={labelledBy}
      disabled={disabled}
      onClick={() => onChange(!on)}
    />
  );
}

/** Opens as long as it is mounted; Escape and the buttons inside close it. */
export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id={heading}>{title}</h2>
      {children}
    </dialog>
  );
}
