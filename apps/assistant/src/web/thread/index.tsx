/** The conversation and its composer. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';

import type { IItem } from '../../shared/contract';
import { addressOf, usePlace } from '../app/address';
import { useVisible } from '../app/browser';
import { useDesk } from '../app/desk';
import { longDate } from '../app/times';
import { useLocale, useWords } from '../app/words';
import { words } from '../messages/thread';
import { Button, Icon } from '../ui';
import { Flight } from '../ui/Flight';
import { Box } from './Box';
import { Item } from './Item';
import { asksPerson, daysOf, whenWords, type ILine } from './line';
import { useReading } from './place';
import { useShown } from './shown';
import './thread.css';
import { TakeBack } from './TakeBack';
import { TemporarySearch } from './TemporarySearch';
import { TurnLine } from './TurnLine';
import { Unsent } from './Unsent';

/** Page up and down leave a few lines of what was there. */
const PAGE = 0.85;

/** What the person said last before this item. */
function askedBefore(items: readonly IItem[], item: IItem): string | undefined {
  return items.findLast(({ who, pos }) => who === 'person' && pos < item.pos)?.text;
}

function Line({ line, children }: { line: ILine; children: React.ReactNode }) {
  const { item, time, again } = line;
  const asks = item !== undefined && asksPerson(item);
  return (
    <li
      className="at"
      data-pos={item?.pos}
      data-asks={asks ? '' : undefined}
      data-place={item ? '' : undefined}
      tabIndex={item ? -1 : undefined}
    >
      {!again || asks ? <span className="time">{time}</span> : null}
      {children}
    </li>
  );
}

function Days({ onActed }: { onActed: () => void }) {
  const locale = useLocale();
  const { items, unsent, profile, turn, editEntry, browser, person } = useDesk();
  const answering = turn && turn.state !== 'failed' ? turn.id : undefined;
  // Older replies have no action card. Keep their original launch point, but only one per turn.
  const guided = useMemo(
    () =>
      new Set(
        items.flatMap(({ turn, cards }) =>
          turn && cards?.some((card) => card.kind === 'reading') ? [turn] : [],
        ),
      ),
    [items],
  );
  const days = useMemo(() => daysOf(items, unsent, profile.zone), [items, unsent, profile.zone]);
  return days.map(({ date, lines }) => (
    <section key={date} aria-label={longDate(date, locale)}>
      <h2 className="day">{longDate(date, locale)}</h2>
      <ol>
        {lines.map((line) => (
          <Line key={line.key} line={line}>
            {line.item?.who === 'person' && line.item.turn && line.item.turn !== answering ? (
              <TakeBack turn={line.item.turn} text={line.item.text} />
            ) : null}
            {line.item ? (
              <Item
                item={line.item}
                guided={!!line.item.turn && guided.has(line.item.turn)}
                preview={
                  line.item.cause === 'answer' || line.item.cause === 'said'
                    ? browser?.find((p) => p.person === person && p.turn === line.item?.turn)
                    : undefined
                }
                asked={line.item.notOnAgenda ? askedBefore(items, line.item) : undefined}
                onPutOnAgenda={editEntry}
              />
            ) : null}
            {line.unsent ? <Unsent unsent={line.unsent} onActed={onActed} /> : null}
          </Line>
        ))}
      </ol>
    </section>
  ));
}

function Earlier({ onAgain }: { onAgain: () => void }) {
  const t = useWords(words);
  const { older } = useDesk();
  if (older === 'loading') return <p className="earlier">{t.older}</p>;
  if (older !== 'failed') return null;
  return (
    <p className="earlier" role="alert">
      {t.olderFailed} <Button onClick={onAgain}>{t.again}</Button>
    </p>
  );
}

function Next({ now }: { now: number }) {
  const t = useWords(words);
  const locale = useLocale();
  const { next, profile } = useDesk();
  return (
    <p className="next">
      {next ? (
        <a href={addressOf('agenda')}>
          {t.next}{' '}
          <b>
            {whenWords(next.at, now, profile.zone, locale, t)} <bdi>{next.title}</bdi>
          </b>
        </a>
      ) : (
        t.noNext
      )}
    </p>
  );
}

/** Opens the conversation at the item the address names, as soon as it is loaded. */
function useOpenedAt(toItem: (pos: number) => HTMLElement | undefined) {
  const place = usePlace();
  const { items, from, more, older, loadOlder } = useDesk();
  const wanted = useRef<number>(undefined);
  const visited = useRef<unknown>(undefined);
  const missing =
    place.at !== undefined &&
    place.at >= from &&
    place.at <= (items.at(-1)?.pos ?? 0) &&
    !items.some((item) => item.pos === place.at);
  useLayoutEffect(() => {
    if (visited.current !== place) {
      visited.current = place;
      wanted.current = place.at;
    }
    const at = wanted.current;
    if (at === undefined || older !== 'idle') return;
    if (more && from > at) return loadOlder(at);
    // A notification can be quicker than the page it opens.
    if ((items.at(-1)?.pos ?? 0) < at) return;
    wanted.current = undefined;
    if (missing) return;
    const item = toItem(at);
    if (!item) return;
    item.focus({ preventScroll: true });
    // Again for the same item, too.
    delete item.dataset['found'];
    void item.offsetWidth;
    item.dataset['found'] = '';
    item.addEventListener('blur', () => delete item.dataset['found'], { once: true });
  }, [place, items, from, more, older, loadOlder, toItem, missing]);
  const loadAgain = useCallback(() => loadOlder(wanted.current), [loadOlder]);
  return { loadAgain, missing };
}

export function Conversation({ now, nextInPanel = false }: { now: number; nextInPanel?: boolean }) {
  const t = useWords(words);
  const desk = useDesk();
  const { items, unsent, turn, more, older, loadOlder, seen } = desk;
  const { screen, at } = usePlace();
  const visible = useVisible();
  const box = useRef<HTMLTextAreaElement>(null);
  const starting =
    !more &&
    !turn &&
    !unsent.length &&
    (!items.length || (items.length === 1 && items[0]?.cause === 'first'));
  const newest = items.findLast(({ who }) => who === 'assistant')?.pos ?? 0;
  const reading = useReading({
    shown: desk,
    newest,
    onNearTop: useCallback(() => {
      if (older === 'idle') loadOlder();
    }, [older, loadOlder]),
  });
  const { scroller, content, away, fresh, onScroll, toEnd, toItem } = reading;
  const { loadAgain, missing } = useOpenedAt(toItem);
  const toBox = useCallback(() => box.current?.focus({ preventScroll: true }), []);
  const down = () => {
    toEnd();
    toBox();
  };
  const page = (direction: number) => {
    const line = scroller.current;
    line?.scrollBy({ top: direction * line.clientHeight * PAGE });
  };
  const here = screen === 'talk' && visible;
  useShown(scroller, items, here);

  useEffect(() => {
    if (here) seen();
  }, [here, items, seen]);
  useEffect(() => {
    if (screen === 'talk' && at === undefined) toBox();
  }, [screen, at, toBox]);
  // A short conversation in a high window has nothing to scroll to what was said before.
  useEffect(() => {
    if (more && here) onScroll();
  }, [items, more, here, onScroll]);

  return (
    <div className="conversation">
      {missing ? (
        <p className="earlier" role="status">
          {t.find.missing}
        </p>
      ) : null}
      <div
        className="line"
        ref={scroller}
        onScroll={onScroll}
        tabIndex={0}
        role="group"
        aria-label={t.label}
      >
        <div ref={content}>
          <Earlier onAgain={loadAgain} />
          {starting ? (
            <div className="welcome">
              <Flight />
              {items.length === 0 ? <p>{t.empty}</p> : null}
            </div>
          ) : null}
          <Days onActed={toBox} />
          {turn ? <TurnLine key={`${turn.id} ${turn.state}`} turn={turn} onActed={toBox} /> : null}
        </div>
      </div>
      {away ? (
        <div className="reach">
          <button type="button" className="down" onClick={down}>
            <Icon name="down" />
            {fresh ? t.downNew : t.down}
          </button>
        </div>
      ) : null}
      <div className="now">
        <div>
          <Box starting={starting} box={box} onSent={toEnd} onPage={page} />
          <div className="conversation-tools">
            {nextInPanel ? null : <Next now={now} />}
            {desk.temporarySearch && screen === 'talk' ? (
              <TemporarySearch key={desk.person} />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
