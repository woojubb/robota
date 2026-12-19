/**
 * The place of the keyboard. What one pressed often goes away with what it did; the keyboard then goes on
 * at the nearest place around it that is still there, instead of at the top of the page. Such a place is
 * marked with `data-place` and can be focused, like the item a card stands in.
 */
const PLACE = '[data-place]';

const isThere = (element: HTMLElement): boolean =>
  element.isConnected && !element.matches(':disabled') && !element.closest('[hidden]');

/** The element and everything around it, from the inside out. */
function pathOf(target: EventTarget | null): HTMLElement[] {
  const path: HTMLElement[] = [];
  let element = target instanceof HTMLElement ? target : null;
  while (element && element !== document.body) {
    path.push(element);
    element = element.parentElement;
  }
  return path;
}

/** Where everything begins: the box to write in, or the screen that is open. */
function beginning(): HTMLElement | null {
  const box = document.getElementById('say');
  return box && isThere(box) ? box : document.querySelector('main');
}

function goBack([element, ...around]: readonly HTMLElement[]): void {
  const place =
    element && isThere(element)
      ? element
      : around.find((one) => one.matches(PLACE) && isThere(one));
  (place ?? beginning())?.focus({ preventScroll: true });
}

const isLost = (): boolean => !document.activeElement || document.activeElement === document.body;

/** Gives back how to return to where the keyboard is now. */
export function rememberPlace(): () => void {
  const path = pathOf(document.activeElement);
  return () => {
    if (path.length > 0) goBack(path);
  };
}

/** Looks after it for the whole page; gives back how to end that. */
export function keepFocus(): () => void {
  let path: readonly HTMLElement[] = [];
  const remember = ({ target }: FocusEvent) => {
    path = pathOf(target);
  };
  /** Who presses on the ground has put the keyboard down on purpose. */
  const putDown = ({ target }: Event) => {
    if (!(target instanceof Node && path[0]?.contains(target))) path = [];
  };
  const watch = new MutationObserver(() => {
    const [last] = path;
    if (!last || !isLost()) return;
    // A button that is only busy comes back.
    if (last.isConnected && last.matches(':disabled')) return;
    goBack(path);
  });
  document.addEventListener('focusin', remember);
  document.addEventListener('pointerdown', putDown);
  watch.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled'],
  });
  return () => {
    document.removeEventListener('focusin', remember);
    document.removeEventListener('pointerdown', putDown);
    watch.disconnect();
  };
}
