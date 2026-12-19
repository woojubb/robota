/** Where a memory stands on the page. `person` and `place` also have a name. */
export const MEMORY_TOPICS = ['me', 'routine', 'person', 'place', 'other'] as const;
export type TMemoryTopic = (typeof MEMORY_TOPICS)[number];

export interface IMemoryInput {
  text: string;
  about: TMemoryTopic;
  name?: string;
}

export interface IMemoryView extends IMemoryInput {
  id: string;
  /** Said in the conversation, or written on the memory page. */
  from: 'talk' | 'written';
  at: string;
  /** Whether messages of the conversation belong to it, which can be deleted with it. */
  words: boolean;
}
