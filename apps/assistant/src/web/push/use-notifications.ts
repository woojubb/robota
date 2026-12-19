/** The notifications of this browser as a screen shows them: where they stand, and turning them on or off. */
import { useCallback, useEffect, useState } from 'react';

import { useAttempt } from '../actions/attempt';
import { useDesk } from '../app/desk';
import { standing, subscribe, unsubscribe, type TStanding } from './browser';

export type TNotifications = TStanding | 'checking' | 'asking' | 'turning';

export function useNotifications() {
  const { person, pushKey, call, refresh } = useDesk();
  const [state, setState] = useState<TNotifications>('checking');
  const { problem, attempt } = useAttempt();

  const check = useCallback(
    async (): Promise<void> => setState(await standing({ person, pushKey, call })),
    [person, pushKey, call],
  );
  useEffect(() => {
    void check();
    // The permission can be changed in the browser's own settings, which no event tells everywhere.
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [check]);

  async function turnOn(): Promise<void> {
    await attempt(async () => {
      setState('asking');
      if ((await Notification.requestPermission()) === 'granted') {
        setState('turning');
        await subscribe({ person, pushKey, call });
      }
      return {};
    });
    await check();
    refresh();
  }
  async function turnOff(): Promise<void> {
    await attempt(async () => {
      await unsubscribe(person, call);
      return {};
    });
    await check();
    refresh();
  }
  return { state, turnOn, turnOff, ...(problem ? { problem } : {}) };
}
