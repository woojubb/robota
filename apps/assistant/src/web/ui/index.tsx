/** The small parts every screen is made of. */
import {
  useLayoutEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';

import { rememberPlace } from './focus';
import './ui.css';

export { Icon } from './Icon';

/** `main`: the one step that leads on. `now`: answers something the assistant asked. */
export type TButtonKind = 'plain' | 'main' | 'now' | 'quiet' | 'danger';

export function Button({
  kind = 'plain',
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: TButtonKind; 'data-first'?: '' }) {
  const variant = kind === 'main' || kind === 'now' ? 'primary' : kind;
  return (
    <button
      {...rest}
      type={type}
      className="pd-action"
      data-pd-variant={variant === 'plain' ? undefined : variant}
    />
  );
}

interface IFieldProps {
  /** Where the keyboard begins in a dialog. */
  'data-first'?: '';
  label: string;
  note?: string;
  /** What is wrong with what was typed. */
  wrong?: string;
}

/** The note stands beside the label and not in it, where it would become a part of the field's name. */
function Field({
  label,
  note,
  wrong,
  id,
  children,
}: IFieldProps & {
  id: string | undefined;
  children: (control: { id: string; 'aria-describedby': string | undefined }) => ReactNode;
}) {
  const own = useId();
  const control = id ?? own;
  const said = wrong ?? note;
  return (
    <div className="pd-field">
      <label htmlFor={control}>{label}</label>
      {children({ id: control, 'aria-describedby': said ? `${own}-said` : undefined })}
      {said ? (
        <small
          id={`${own}-said`}
          role={wrong ? 'alert' : undefined}
        >
          {said}
        </small>
      ) : null}
    </div>
  );
}

export function TextField({
  label,
  note,
  wrong,
  id,
  ...rest
}: IFieldProps & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <Field label={label} note={note} wrong={wrong} id={id}>
      {(control) => (
        <input {...rest} {...control} className="pd-input" aria-invalid={wrong ? true : undefined} />
      )}
    </Field>
  );
}

export function TextArea({
  label,
  note,
  wrong,
  id,
  ...rest
}: IFieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <Field label={label} note={note} wrong={wrong} id={id}>
      {(control) => (
        <textarea
          {...rest}
          {...control}
          className="pd-input"
          aria-invalid={wrong ? true : undefined}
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

/** Opens as long as it is mounted; Escape and the buttons inside close it. The keyboard begins at `data-first`. */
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
  // Before the dialog leaves the page, while the browser still knows what it was opened over.
  useLayoutEffect(() => {
    const element = dialog.current;
    const goBack = rememberPlace();
    if (element && !element.open) element.showModal();
    element?.querySelector<HTMLElement>('[data-first]')?.focus();
    return () => {
      element?.close();
      goBack();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="pd-dialog dialog"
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
