/**
 * The codes that were asked for, kept in this tab while the mail is read, so that a reload does not cost
 * another one. A code opens a session only together with the request it was mailed for.
 */
export interface ICodeRequest {
  email: string;
  requestId: string;
  askedAt: number;
}

/** How long a mailed code works, and how soon another one is mailed to the same address. */
export const CODE_LIFETIME_MS = 10 * 60_000;
export const RESEND_MS = 60_000;

const KEY = 'sign-in-codes';

const isRequest = (value: unknown): value is ICodeRequest => {
  const { email, requestId, askedAt } = (value ?? {}) as Partial<ICodeRequest>;
  return typeof email === 'string' && typeof requestId === 'string' && typeof askedAt === 'number';
};

/** Those whose codes can still work, the newest first. */
export const live = (requests: readonly ICodeRequest[]) =>
  requests.filter(({ askedAt }) => Date.now() - askedAt < CODE_LIFETIME_MS);

export const secondsToResend = (askedAt: number) =>
  Math.max(0, Math.ceil((askedAt + RESEND_MS - Date.now()) / 1_000));

/** A browser that keeps nothing only forgets them at a reload. */
export function keepRequests(requests: readonly ICodeRequest[]): void {
  try {
    if (requests.length > 0) sessionStorage.setItem(KEY, JSON.stringify(requests));
    else sessionStorage.removeItem(KEY);
  } catch {
    return;
  }
}

export function keptRequests(): ICodeRequest[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '[]');
    return Array.isArray(kept) ? live(kept.filter(isRequest)) : [];
  } catch {
    return [];
  }
}
