/** For what cannot be taken back: the button works once what is asked for has been typed. */
import { useTyped } from '@robota-sdk/service-kit/web';
import type { ReactNode } from 'react';

import { Button, Dialog, TextField } from '../ui';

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
  const { confirmed, field } = useTyped(props.expected);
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
        <TextField label={props.prompt} data-first="" {...field} />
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
