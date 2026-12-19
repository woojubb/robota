/** A card that waits for the person, and what became of it. */
import { useState } from 'react';

import type { IActionView, TCard } from '../../shared/contract';
import { LetterCard } from './LetterCard';
import { ManyCard } from './ManyCard';

import './actions.css';

export function ActionCard({ card }: { card: Extract<TCard, { kind: 'action' }> }) {
  // What was decided here is known before the conversation brings it.
  const [decided, setDecided] = useState<IActionView>();
  const action = card.action.state === 'waiting' ? (decided ?? card.action) : card.action;
  if (action.letter)
    return <LetterCard action={action} letter={action.letter} onDecided={setDecided} />;
  return action.many ? (
    <ManyCard action={action} many={action.many} onDecided={setDecided} />
  ) : null;
}
