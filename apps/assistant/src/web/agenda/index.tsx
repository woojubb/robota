/** What is to come: the screen, the panel beside the conversation, the card inside it, and the form. */
import type { IEntryInput, IEntryView, TCard } from '../../shared/contract';

export function AgendaScreen() {
  return null;
}

export function AgendaPanel() {
  return null;
}

export function EntryCard(_props: { card: Extract<TCard, { kind: 'entry' }> }) {
  return null;
}

export function EntryDialog(_props: {
  entry: IEntryView | Partial<IEntryInput>;
  onClose: () => void;
}) {
  return null;
}
