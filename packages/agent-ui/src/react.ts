import {
  useLayoutEffect,
  type ChangeEvent,
  type KeyboardEvent,
  type RefObject,
  type SyntheticEvent,
} from 'react';

import { messageKey } from './message-key.js';

interface IMessageComposer {
  box: RefObject<HTMLTextAreaElement | null>;
  text: string;
  blocked: boolean;
  write(text: string): void;
  /** Return true once the owner has accepted this exact draft for delivery. */
  send(text: string): boolean;
  onSent?(): void;
}

/** A controlled editor. The host decides how to persist, validate and deliver each draft. */
export function useMessageComposer({ box, text, blocked, write, send, onSent }: IMessageComposer) {
  const canSend = !blocked && text.trim().length > 0;
  const submit = () => {
    if (!canSend || !send(text)) return;
    write('');
    onSent?.();
  };

  useLayoutEffect(() => {
    const grow = () => {
      const element = box.current;
      if (!element) return;
      element.style.height = 'auto';
      element.style.height = `${element.scrollHeight}px`;
    };
    grow();
    window.addEventListener('resize', grow);
    return () => window.removeEventListener('resize', grow);
  }, [box, text]);

  return {
    canSend,
    onSubmit(event: SyntheticEvent<HTMLFormElement>) {
      event.preventDefault();
      submit();
      box.current?.focus();
    },
    field: {
      value: text,
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => write(event.currentTarget.value),
      onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
        if (event.defaultPrevented || messageKey(event.nativeEvent) !== 'send') return;
        event.preventDefault();
        submit();
      },
    },
  };
}
