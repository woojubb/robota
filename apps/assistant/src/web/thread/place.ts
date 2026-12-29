/**
 * Where one reads in the conversation. It stays there whatever is added above or below; at the end it
 * follows, but never past the beginning of something new.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

const NEAR_END_PX = 48;
const NEAR_TOP_PX = 320;
const ROOM_ABOVE_PX = 12;

/** The item at the upper edge and how far from it; nothing: the end. */
type TPlace = { pos: number; top: number } | undefined;

interface IReading {
  scroller: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  /** One is not at the end. */
  away: boolean;
  /** Something came below in the meantime. */
  fresh: boolean;
  onScroll: () => void;
  toEnd: () => void;
  /** Puts the item, or the first after it, near the top; says which it was. */
  toItem: (pos: number) => HTMLElement | undefined;
}

interface IReadingInput {
  /** Changes whenever what is shown does. */
  shown: unknown;
  /** The last thing the assistant said. */
  newest: number;
  onNearTop: () => void;
}

const itemsIn = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>('[data-pos]')];
const topOf = (item: HTMLElement, box: HTMLElement) =>
  item.getBoundingClientRect().top - box.getBoundingClientRect().top;

export function useReading({ shown, newest, onNearTop }: IReadingInput): IReading {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const place = useRef<TPlace>(undefined);
  const newestSeen = useRef(newest);
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);

  const settle = useCallback(() => {
    const box = scroller.current;
    // A screen that is not shown has no height and keeps its place for later.
    if (!box || box.clientHeight === 0) return;
    const now = place.current;
    if (!now) {
      box.scrollTop = box.scrollHeight;
      return;
    }
    const item = box.querySelector<HTMLElement>(`[data-pos="${now.pos}"]`);
    if (item) box.scrollTop += topOf(item, box) - now.top;
  }, []);

  const onScroll = useCallback(() => {
    const box = scroller.current;
    if (!box || box.clientHeight === 0) return;
    const left = box.scrollHeight - box.scrollTop - box.clientHeight;
    const first =
      left > NEAR_END_PX
        ? itemsIn(box).find((item) => topOf(item, box) + item.offsetHeight > 0)
        : undefined;
    place.current = first && { pos: Number(first.dataset['pos']), top: topOf(first, box) };
    setAway(left > NEAR_END_PX);
    if (left <= NEAR_END_PX) setFresh(false);
    if (box.scrollTop < NEAR_TOP_PX) onNearTop();
  }, [onNearTop]);

  const toItem = useCallback(
    (pos: number) => {
      const box = scroller.current;
      const items = box ? itemsIn(box) : [];
      const item = items.find((one) => Number(one.dataset['pos']) >= pos) ?? items.at(-1);
      if (!item) return undefined;
      place.current = { pos: Number(item.dataset['pos']), top: ROOM_ABOVE_PX };
      settle();
      onScroll();
      return item;
    },
    [settle, onScroll],
  );

  const toEnd = useCallback(() => {
    place.current = undefined;
    settle();
    setAway(false);
    setFresh(false);
  }, [settle]);

  useLayoutEffect(() => {
    const box = scroller.current;
    const before = newestSeen.current;
    newestSeen.current = newest;
    settle();
    if (!box || newest <= before) return;
    if (place.current) return setFresh(true);
    const begun = itemsIn(box).find(
      (item) => Number(item.dataset['pos']) > before && 'assistant' in item.dataset,
    );
    if (!begun) return;
    if (topOf(begun, box) < 0) toItem(Number(begun.dataset['pos']));
    if (box.clientHeight && !document.hidden) {
      begun.dataset['arrived'] = '';
      begun.addEventListener('animationend', () => delete begun.dataset['arrived'], { once: true });
    }
  }, [shown, newest, settle, toItem]);

  // Letters arrive late, cards open, windows change: the place stays.
  useEffect(() => {
    const watch = new ResizeObserver(settle);
    if (scroller.current) watch.observe(scroller.current);
    if (content.current) watch.observe(content.current);
    return () => watch.disconnect();
  }, [settle]);

  return { scroller, content, away, fresh, onScroll, toEnd, toItem };
}
