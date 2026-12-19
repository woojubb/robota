/** The box to write in. It stands at "now" on the line of time, and keeps what was begun. */
import { useId, useLayoutEffect, useState, type KeyboardEvent, type RefObject } from 'react';

import { LIMITS } from '../../shared/contract';
import { useNow } from '../app/browser';
import { useDesk } from '../app/desk';
import { nextDay } from '../app/times';
import { fill, useLocale, useWords } from '../app/words';
import { words } from '../messages/thread';
import { Icon } from '../ui';
import { whenWords } from './line';
import { leftToday, waitingFull } from './room';

const CHARS_SAID_FROM = 200;
const DAY_SAID_FROM = 10;
/** What browsers report for a key the input method is still using, also right after it ended. */
const INPUT_METHOD_KEY = 229;

const isComposing = ({ nativeEvent, keyCode }: KeyboardEvent) =>
  nativeEvent.isComposing || keyCode === INPUT_METHOD_KEY;

/** What stands in the way of sending, or will soon. */
function useRoom(chars: number): { text?: string; full: boolean } {
  const t = useWords(words).box;
  const named = useWords(words);
  const locale = useLocale();
  const now = useNow();
  const { items, unsent, profile, messagesLeft } = useDesk();
  const today = leftToday(messagesLeft, unsent);
  if (today === 0) {
    const when = whenWords(nextDay(now), now, profile.zone, locale, named);
    return { text: fill(t.dayFull, { limit: LIMITS.messagesPerDay, when }), full: true };
  }
  if (waitingFull(items, unsent))
    return { text: fill(t.waitingFull, { limit: LIMITS.waitingMessages }), full: true };
  const left = LIMITS.messageChars - chars;
  if (left < 0) return { text: fill(t.over, { count: -left }), full: true };
  if (left <= CHARS_SAID_FROM) return { text: fill(t.left, { count: left }), full: false };
  if (today <= DAY_SAID_FROM) return { text: fill(t.dayLeft, { count: today }), full: false };
  return { full: false };
}

interface IBoxProps {
  box: RefObject<HTMLTextAreaElement | null>;
  onSent: () => void;
  /** Page up (-1) and down (1) move the conversation without leaving the box. */
  onPage: (direction: number) => void;
}

export function Box({ box, onSent, onPage }: IBoxProps) {
  const t = useWords(words).box;
  const { say, kept } = useDesk();
  const [text, setText] = useState(() => kept.read().draft);
  const id = useId();
  const room = useRoom([...text.trim()].length);
  const empty = text.trim() === '';

  useLayoutEffect(() => {
    const grow = () => {
      const element = box.current;
      if (!element) return;
      element.style.height = 'auto';
      element.style.height = `${element.scrollHeight}px`;
    };
    grow();
    addEventListener('resize', grow);
    return () => removeEventListener('resize', grow);
  }, [text, box]);

  const write = (next: string) => {
    setText(next);
    kept.change((now) => ({ ...now, draft: next }));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      onPage(event.key === 'PageUp' ? -1 : 1);
    }
    if (event.key !== 'Enter' || event.shiftKey || isComposing(event)) return;
    event.preventDefault();
    send();
  };
  const send = () => {
    if (empty || room.full) return;
    say(text.trim());
    write('');
    onSent();
  };

  return (
    <form
      className="box"
      onSubmit={(event) => {
        event.preventDefault();
        send();
        box.current?.focus();
      }}
    >
      <div className="writing">
        <textarea
          ref={box}
          id="say"
          rows={1}
          value={text}
          aria-label={t.label}
          aria-describedby={room.text ? id : undefined}
          placeholder={t.placeholder}
          autoComplete="off"
          onChange={(event) => write(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" aria-label={t.send} disabled={room.full}>
          <Icon name="send" />
        </button>
      </div>
      {room.text ? (
        <p id={id} className="room" data-full={room.full ? '' : undefined} role="status">
          {room.text}
        </p>
      ) : null}
    </form>
  );
}
