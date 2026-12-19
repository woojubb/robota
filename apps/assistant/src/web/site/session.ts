import { useEffect, useState } from 'react';

import type { ISessionView } from '../../shared/contract';
import { ask } from '../app/client';

/** Whether somebody is signed in and whether new people are taken; nothing until the server has said so. */
export function useSession(): ISessionView | undefined {
  const [session, setSession] = useState<ISessionView>();
  useEffect(() => {
    const controller = new AbortController();
    ask<ISessionView>('GET', '/session', { signal: controller.signal }).then(
      (answer) => {
        if (!controller.signal.aborted) setSession(answer);
      },
      // The page is complete without the answer, and signing in says what is wrong.
      () => undefined,
    );
    return () => controller.abort();
  }, []);
  return session;
}
