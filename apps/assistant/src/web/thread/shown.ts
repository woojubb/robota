/** Tells the desk which items were really in view, so that it sends no notification and no mail about them. */
import { useEffect, type RefObject } from 'react';

import type { IItem } from '../../shared/contract';
import { useDesk } from '../app/desk';

/** A sliver at the edge is not seen. */
const INSIDE = '-24px 0px -24px 0px';

export function useShown(
  scroller: RefObject<HTMLElement | null>,
  items: readonly IItem[],
  here: boolean,
): void {
  const { shown } = useDesk();
  useEffect(() => {
    const root = scroller.current;
    if (!root || !here) return undefined;
    const byPosition = new Map(items.map((item) => [String(item.pos), item]));
    const watch = new IntersectionObserver(
      (entries) => {
        for (const { isIntersecting, target } of entries) {
          const item = byPosition.get((target as HTMLElement).dataset['pos'] ?? '');
          if (isIntersecting && item) shown(item);
        }
      },
      { root, rootMargin: INSIDE },
    );
    for (const element of root.querySelectorAll('[data-pos]')) watch.observe(element);
    return () => watch.disconnect();
  }, [scroller, items, here, shown]);
}
