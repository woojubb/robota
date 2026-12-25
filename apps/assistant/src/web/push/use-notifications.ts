/** The notifications of this browser as a screen shows them: where they stand, and turning them on or off. */
import { useCallback, useEffect, useRef, useState } from 'react';

import { useAttempt } from '../actions/attempt';
import { useDesk } from '../app/desk';
import { standing, subscribe, unsubscribe, type TStanding } from './browser';

export type TNotifications = TStanding | 'checking' | 'asking' | 'turning';

export function useNotifications() {
  const { person, pushKey, call, refresh } = useDesk();
  const [state, setState] = useState<TNotifications>('checking');
  const { problem, attempt } = useAttempt();
  /** What a press is doing is what is shown until it is done; it ends with a check of its own. */
  const pressed = useRef(false);
  /** The newest check. An older one, and one from before a press, answers too late to say anything. */
  const newest = useRef(0);

  const check = useCallback(async (): Promise<void> => {
    if (pressed.current) return;
    const asked = ++newest.current;
    const now = await standing({ person, pushKey, call });
    if (asked === newest.current) setState(now);
  }, [person, pushKey, call]);
  useEffect(() => {
    void check();
    // The permission can be changed in the browser's own settings, which no event tells everywhere.
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [check]);

  async function press(work: () => Promise<void>): Promise<void> {
    if (pressed.current) return;
    pressed.current = true;
    newest.current += 1;
    await attempt(async () => {
      await work();
      return {};
    });
    pressed.current = false;
    await check();
    refresh();
  }
  const turnOn = (): Promise<void> =>
    press(async () => {
      setState('asking');
      if ((await Notification.requestPermission()) !== 'granted') return;
      setState('turning');
      await subscribe({ person, pushKey, call });
    });
  const turnOff = (): Promise<void> => press(() => unsubscribe(person, call));
  return { state, turnOn, turnOff, ...(problem ? { problem } : {}) };
}
