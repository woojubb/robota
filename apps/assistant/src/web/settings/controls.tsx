/** The controls the forms and the settings share: one of a few, and one of many. */
import { useId, type ReactNode, type SelectHTMLAttributes } from 'react';

import './controls.css';

export interface IOption<T extends string> {
  value: T;
  text: string;
}

/** One of a few, all of them in sight. */
export function Choice<T extends string>({
  label,
  hideLabel,
  options,
  value,
  onChange,
}: {
  label: string;
  hideLabel?: boolean;
  options: readonly IOption<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className="choice">
      <legend className={hideLabel ? 'hidden-words' : undefined}>{label}</legend>
      <div className="choice-options">
        {options.map((option) => (
          <label key={option.value}>
            <input
              type="radio"
              name={name}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            <span>{option.text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Select({
  label,
  hideLabel,
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  hideLabel?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="select">
      <span className={hideLabel ? 'hidden-words' : 'select-name'}>{label}</span>
      <span className="select-box">
        <select {...rest} className="pd-input">{children}</select>
      </span>
    </label>
  );
}
