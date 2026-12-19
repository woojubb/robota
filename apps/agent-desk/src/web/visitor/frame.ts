import { useEffect } from 'react';

/** The website's own button is under the page, which therefore has to bring one to close it. */
export const coversHost = (): boolean => location.hash === '#full';

/**
 * What the page says to the website that embeds it: that it is there and can be closed, that it is no
 * longer, or that the visitor wants it closed. It carries nothing about the conversation, so it may go to
 * any site.
 */
export function tellHost(event: 'ready' | 'gone' | 'close'): void {
  if (window.parent !== window) window.parent.postMessage({ robotaDesk: event }, '*');
}

/**
 * Keeps the page exactly over what is visible. An open phone keyboard makes that part shorter, and some
 * browsers also move it down over a page that stays as tall as before, so its height alone is not enough.
 */
export function useVisibleFrame(): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const fit = () => {
      // A zoomed page has a smaller visual viewport without any keyboard.
      if (view.scale > 1.01) return;
      const { style } = document.documentElement;
      style.setProperty('--view-height', `${view.height}px`);
      style.setProperty('--view-top', `${view.offsetTop}px`);
      // Sideways, a keyboard leaves less than the page needs, which then scrolls.
      const { activeElement: active } = document;
      if (active?.matches('input, textarea')) active.scrollIntoView({ block: 'nearest' });
    };
    fit();
    view.addEventListener('resize', fit);
    view.addEventListener('scroll', fit);
    return () => {
      view.removeEventListener('resize', fit);
      view.removeEventListener('scroll', fit);
    };
  }, []);
}

/**
 * Opening the chat on a website hands it the focus: whoever has a keyboard at hand can write at once.
 * On a phone that would open the keyboard over the greeting, so there the first tap decides.
 */
export function useFrameFocus(embedded: boolean): void {
  useEffect(() => {
    if (!embedded || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    const enter = () => {
      if (document.activeElement === document.body) document.querySelector('textarea')?.focus();
    };
    if (document.hasFocus()) enter();
    addEventListener('focus', enter);
    return () => removeEventListener('focus', enter);
  }, [embedded]);
}
