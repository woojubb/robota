/** The parts of a browser that jsdom does not have, to be moved by a test. */
import { vi } from 'vitest';

interface IWatched {
  callback: IntersectionObserverCallback;
  elements: Set<Element>;
}

export function standInBrowser() {
  let wide = true;
  const onWidth = new Set<() => void>();
  const watching = new Set<IWatched>();
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return wide;
    },
    addEventListener: (_name: string, listener: () => void) => onWidth.add(listener),
    removeEventListener: (_name: string, listener: () => void) => onWidth.delete(listener),
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly watched: IWatched;
      constructor(callback: IntersectionObserverCallback) {
        watching.add((this.watched = { callback, elements: new Set() }));
      }
      observe(element: Element) {
        this.watched.elements.add(element);
      }
      disconnect() {
        watching.delete(this.watched);
      }
    },
  );
  return {
    width(next: 'wide' | 'narrow') {
      wide = next === 'wide';
      for (const listener of onWidth) listener();
    },
    /** This element came into view. */
    view(target: Element) {
      for (const { callback, elements } of watching)
        if (elements.has(target))
          callback(
            [{ isIntersecting: true, target } as unknown as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
    },
  };
}
