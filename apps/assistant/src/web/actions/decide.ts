/** The one decision on a card: pressed twice, on one page or on two, it counts once. */
import { useRef } from 'react';

import type { IActionView, ILetter } from '../../shared/contract';
import { useDesk } from '../app/desk';
import { useAttempt, type TProblem } from './attempt';

type TDecision = { approve: true; letter?: ILetter } | { approve: false };

export function useDecision(action: IActionView, onDecided: (action: IActionView) => void) {
  const desk = useDesk();
  const { busy, problem, attempt } = useAttempt();
  const decided = useRef(false);
  async function decide(decision: TDecision): Promise<void> {
    if (decided.current) return;
    const answer = await attempt(
      () => desk.call('POST /actions/:id', { params: [action.id], body: decision }),
      (code: TProblem) => {
        // Somebody decided elsewhere: the conversation brings what it was.
        if (code === 'conflict') desk.refresh();
      },
    );
    if (!answer) return;
    decided.current = true;
    onDecided(answer.action);
    desk.refresh();
  }
  return { busy, problem, decide };
}
