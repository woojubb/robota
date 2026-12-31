/** The composer keeps the draft when the person leaves the conversation. */
import { useMessageComposer } from '@robota-sdk/agent-ui/react';
import { Action } from '@robota-sdk/product-design';
import { codePoints } from '@robota-sdk/service-kit/web';
import { useId, useState, type RefObject } from 'react';

import { asksForBrowserVision } from '../../shared/browser-vision';
import { LIMITS } from '../../shared/contract';
import { useNow } from '../app/browser';
import { useDesk } from '../app/desk';
import { nextDay } from '../app/times';
import { fill, useLocale, useWords } from '../app/words';
import { ContinueInBrowser } from '../connections/BrowserHandoff';
import { writtenDestination } from '../connections/browser-destination';
import { words } from '../messages/thread';
import { Icon } from '../ui';
import { whenWords } from './line';
import { leftToday, waitingFull } from './room';

const CHARS_SAID_FROM = 200;
const DAY_SAID_FROM = 10;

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
  starting: boolean;
  box: RefObject<HTMLTextAreaElement | null>;
  onSent: () => void;
  /** Page up (-1) and down (1) move the conversation without leaving the box. */
  onPage: (direction: number) => void;
}

export function Box({ starting, box, onSent, onPage }: IBoxProps) {
  const t = useWords(words).box;
  const { say, kept, profile } = useDesk();
  const [text, setText] = useState(() => kept.read().draft);
  const id = useId();
  const destination = writtenDestination(text);
  const browser = useWords(words).browser;
  const paused = profile.browserHost === 'test' && !profile.testBrowserAllowed;
  const renderer = paused
    ? browser.paused
    : profile.testBrowserAllowed
      ? browser[profile.browserHost]
      : undefined;
  const visual = !paused && asksForBrowserVision(text);
  const room = useRoom(codePoints(text.trim()));
  const write = (next: string) => {
    setText(next);
    kept.change((now) => ({ ...now, draft: next }));
  };
  const composer = useMessageComposer({
    box,
    text,
    blocked: room.full,
    write,
    send(message) {
      say(message.trim());
      return true;
    },
    onSent,
  });

  return (
    <form className="box" onSubmit={composer.onSubmit}>
      {starting && !text && !room.full ? (
        <div className="starters">
          {(['agenda', 'memory', 'globe'] as const).map((name) => (
            <Action
              key={name}
              variant="secondary"
              label={t.examples[name].label}
              icon={<Icon name={name} />}
              onClick={() => {
                write(t.examples[name].draft);
                box.current?.focus();
              }}
            />
          ))}
        </div>
      ) : null}
      <div className="writing">
        <textarea
          ref={box}
          id="say"
          rows={1}
          {...composer.field}
          aria-label={t.label}
          aria-describedby={
            [
              ...(room.text ? [id] : []),
              ...(renderer ? [id + '-renderer'] : []),
              ...(visual ? [id + '-vision'] : []),
            ].join(' ') || undefined
          }
          placeholder={t.placeholder}
          autoComplete="off"
          onKeyDown={(event) => {
            if (event.key === 'PageUp' || event.key === 'PageDown') {
              event.preventDefault();
              onPage(event.key === 'PageUp' ? -1 : 1);
              return;
            }
            composer.field.onKeyDown(event);
          }}
        />
        <Action
          type="submit"
          label={t.send}
          icon={<Icon name="send" />}
          isIconOnly
          isDisabled={!composer.canSend}
        />
      </div>
      {renderer ? (
        <p className="room" id={id + '-renderer'}>
          {renderer}
        </p>
      ) : null}
      {visual ? (
        <p className="room" id={id + '-vision'}>
          {browser.vision}
        </p>
      ) : null}
      {destination ? <ContinueInBrowser url={destination} draft /> : null}
      {room.text ? (
        <p id={id} className="room" data-full={room.full ? '' : undefined} role="status">
          {room.text}
        </p>
      ) : null}
    </form>
  );
}
