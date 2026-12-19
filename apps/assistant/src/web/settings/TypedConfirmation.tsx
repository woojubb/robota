/** For what cannot be taken back: the button works once what is asked for has been typed. */
import { useState, type ReactNode } from 'react';

import { Button, Dialog, TextField } from '../ui';

const same = (typed: string, expected: string) =>
  typed.trim().normalize('NFC').toLowerCase() === expected.trim().normalize('NFC').toLowerCase();

export function TypedConfirmation(props: {
  title: string;
  text: string;
  prompt: string;
  expected: string;
  action: string;
  cancel: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [typed, setTyped] = useState('');
  const confirmed = same(typed, props.expected);
  return (
    <Dialog title={props.title} onClose={props.onClose}>
      <form
        className="typed"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (confirmed) props.onConfirm();
        }}
      >
        <p>{props.text}</p>
        <TextField
          label={props.prompt}
          value={typed}
          data-first=""
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => setTyped(event.target.value)}
        />
        {props.children}
        <div className="actions">
          <Button type="submit" kind="danger" disabled={!confirmed || props.busy}>
            {props.action}
          </Button>
          <Button kind="quiet" onClick={props.onClose}>
            {props.cancel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
