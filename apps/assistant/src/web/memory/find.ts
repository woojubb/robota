/** Finding a memory by what is typed, and how one is written out. */
import type { IMemoryView } from '../../shared/contract';

const plain = (text: string) => text.normalize('NFC').toLowerCase();

/** Every typed word has to stand somewhere in the memory or its name. */
export function findMemories(memories: readonly IMemoryView[], sought: string): IMemoryView[] {
  const typed = plain(sought).split(/\s+/u).filter(Boolean);
  return memories.filter(({ text, name = '' }) => {
    const whole = plain(`${name} ${text}`);
    return typed.every((word) => whole.includes(word));
  });
}

/** The name of a person or place belongs to the sentence unless the sentence already has it. */
export const needsName = ({ text, name }: Pick<IMemoryView, 'text' | 'name'>): boolean =>
  name !== undefined && !plain(text).includes(plain(name));
