import { useEffect, useRef, useState } from 'react';

import { addressOf } from './address';
import { useVisible } from './browser';

const ENTRY = /^\/assets\/index-[\w-]+\.js$/u;
const MINUTE = 60_000;

/** Read only the entry path from the public Vite shell. Never mount the returned markup. */
async function changed(current: string, signal: AbortSignal): Promise<boolean> {
  const page = await fetch(addressOf('talk'), {
    mode: 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal,
  });
  if (page.status !== 200 || !/^text\/html(?:;|$)/iu.test(page.headers.get('content-type') ?? ''))
    return false;
  const html = await page.text();
  if (html.includes('<!--') || html.match(/<script\b/giu)?.length !== 1) return false;
  const entry = /<script type="module" crossorigin src="([^"]+)"><\/script>/u.exec(html)?.[1];
  return !!entry && ENTRY.test(entry) && entry !== current;
}

/** A tab may outlive the UI for a new reply. Leave this conversation and its draft mounted. */
export function useNewBuild(offline: boolean): boolean {
  const visible = useVisible();
  const [available, show] = useState(false);
  const resumed = useRef(false);
  const next = useRef(0);
  useEffect(() => {
    if (!visible || offline) {
      resumed.current = true;
      return;
    }
    const scripts = document.querySelectorAll('script[type="module"][src]');
    const current = scripts[0]?.getAttribute('src');
    if (scripts.length !== 1 || !current || !ENTRY.test(current)) return;
    const stop = new AbortController();
    const check = async () => {
      if (document.visibilityState !== 'visible' || Date.now() < next.current) return;
      next.current = Date.now() + MINUTE;
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(8_000)]);
      const result = await changed(current, signal).catch(() => false);
      if (!stop.signal.aborted) show(!signal.aborted && result);
    };
    if (resumed.current) void check();
    const timer = setInterval(check, 10 * MINUTE);
    return () => {
      clearInterval(timer);
      stop.abort();
    };
  }, [visible, offline]);
  return visible && !offline && available;
}
