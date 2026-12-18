import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

import { LIMITS } from '../../shared/contract';
import { useChatWords } from '../words';
import { lengthOf } from '../ui/kit';
import { Icon } from '../ui/Icon';

/** The remaining length appears only once it matters. */
const COUNT_FROM = 200;
/** What browsers report for a key that an input method is still using, also right after it finished. */
const INPUT_METHOD_KEY = 229;

/** An Enter that picks a syllable or a candidate belongs to the input method, not to the page. */
const isComposing = (event: KeyboardEvent) =>
  event.nativeEvent.isComposing || event.keyCode === INPUT_METHOD_KEY;

interface IComposerProps {
  /** Takes the text and returns whether it was sent; a message that was not stays in the box. */
  onSend: (text: string) => boolean;
  /** An answer is on its way: writing goes on, sending waits. */
  busy: boolean;
}

export function Composer({ onSend, busy }: IComposerProps) {
  const { t } = useChatWords();
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const left = LIMITS.messageChars - lengthOf(text);
  const sendable = !busy && left >= 0 && text.trim() !== '';

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [text]);

  const send = () => {
    if (sendable && onSend(text)) setText('');
  };

  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
        box.current?.focus();
      }}
    >
      <label className="hidden" htmlFor={id}>
        {t('chat.composerLabel')}
      </label>
      <textarea
        ref={box}
        id={id}
        rows={1}
        value={text}
        placeholder={t('chat.composerPlaceholder')}
        enterKeyHint="send"
        autoComplete="off"
        aria-describedby={left <= COUNT_FROM ? `${id}-count` : undefined}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || isComposing(event)) return;
          event.preventDefault();
          send();
        }}
      />
      {left <= COUNT_FROM && (
        <span id={`${id}-count`} className={left < 0 ? 'count over' : 'count'}>
          {left < 0 ? t('chat.over', { count: -left }) : t('chat.left', { count: left })}
        </span>
      )}
      <button type="submit" className="send" disabled={!sendable} aria-label={t('chat.send')}>
        <Icon name="send" />
      </button>
    </form>
  );
}
