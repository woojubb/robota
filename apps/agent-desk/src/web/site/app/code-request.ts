import { readStored, writeStored } from '../../locale';

/** A code that was asked for: it opens a session only together with the request it was mailed for. */
export interface ICodeRequestKept {
  email: string;
  requestId: string;
  askedAt: number;
}

const KEY = 'desk-sign-in';
/** How long a mailed code works. */
export const CODE_LIFETIME_MS = 10 * 60_000;
/** The server mails one code a minute to an address; another request before that brings none. */
export const RESEND_MS = 60_000;

/**
 * The request is kept in this browser tab while the mail is read, so that a reload, or a phone that drops
 * the tab meanwhile, does not cost another code.
 */
export function keepCodeRequest(request: ICodeRequestKept | undefined): void {
  writeStored('session', KEY, request ? JSON.stringify(request) : null);
}

export function keptCodeRequest(now = Date.now()): ICodeRequestKept | undefined {
  let kept: Partial<ICodeRequestKept> | null = null;
  try {
    kept = JSON.parse(readStored('session', KEY) ?? 'null') as Partial<ICodeRequestKept> | null;
  } catch {
    // Not ours to read; asking for a code writes it anew.
  }
  const { email, requestId, askedAt } = kept ?? {};
  if (typeof email !== 'string' || typeof requestId !== 'string' || typeof askedAt !== 'number')
    return undefined;
  if (now - askedAt < CODE_LIFETIME_MS) return { email, requestId, askedAt };
  keepCodeRequest(undefined);
  return undefined;
}
