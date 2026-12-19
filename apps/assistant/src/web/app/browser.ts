/** What the browser knows and the page follows: how wide it is, whether it is seen, and the time. */
import { useEffect, useState, useSyncExternalStore } from 'react';

const WIDE = '(min-width: 900px)';
const MINUTE_MS = 60_000;

function followWidth(listener: () => void): () => void {
  const query = matchMedia(WIDE);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
/** Wide enough for the column beside the conversation; `app.css` breaks at the same width. */
export const useWide = (): boolean =>
  useSyncExternalStore(followWidth, () => matchMedia(WIDE).matches);

function followVisible(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}
export const useVisible = (): boolean =>
  useSyncExternalStore(followVisible, () => document.visibilityState === 'visible');

/** The time, for words such as "today" that become wrong while the page is open. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}
