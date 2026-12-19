import type { IEntryInput } from './agenda';

/**
 * Something that waits for the person, and what became of it. `unknown`: it may have happened; it is
 * never repeated by itself.
 */
export type TActionState =
  'waiting' | 'declined' | 'expired' | 'doing' | 'done' | 'refused' | 'unknown';

export interface ILetter {
  to: string;
  subject: string;
  body: string;
}

export interface IActionView {
  id: string;
  kind: 'letter' | 'many';
  state: TActionState;
  letter?: ILetter & {
    /** The person never wrote this address themselves. */
    unfamiliar?: true;
  };
  many?: {
    what: 'entries' | 'memories';
    does: 'remove' | 'change';
    titles: string[];
    /** What every one of the entries would become. */
    change?: Partial<IEntryInput>;
  };
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
}
