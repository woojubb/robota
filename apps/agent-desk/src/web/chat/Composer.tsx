import { useMessageComposer } from '@robota-sdk/agent-ui/react';
import { useId, useRef, useState } from 'react';

import { LIMITS } from '../../shared/contract';
import { useChatWords } from '../words';
import { lengthOf } from '../ui/kit';
import { Icon } from '../ui/Icon';

/** The remaining length appears only once it matters. */
const COUNT_FROM = 200;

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
  const composer = useMessageComposer({
    box,
    text,
    write: setText,
    blocked: busy || left < 0,
    send: onSend,
  });

  return (
    <form className="composer" onSubmit={composer.onSubmit}>
      <label className="hidden" htmlFor={id}>
        {t('chat.composerLabel')}
      </label>
      <textarea
        ref={box}
        id={id}
        rows={1}
        {...composer.field}
        placeholder={t('chat.composerPlaceholder')}
        enterKeyHint="send"
        autoComplete="off"
        aria-describedby={left <= COUNT_FROM ? `${id}-count` : undefined}
      />
      {left <= COUNT_FROM && (
        <span id={`${id}-count`} className={left < 0 ? 'count over' : 'count'}>
          {left < 0 ? t('chat.over', { count: -left }) : t('chat.left', { count: left })}
        </span>
      )}
      <button
        type="submit"
        className="send"
        disabled={!composer.canSend}
        aria-label={t('chat.send')}
      >
        <Icon name="send" />
      </button>
    </form>
  );
}
