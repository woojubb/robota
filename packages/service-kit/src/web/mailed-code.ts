/**
 * Signing in with a mailed code, as far as a form can be told about it: which requests are under way, when
 * another one brings a mail, and which of them a code opens. The server's side is `sign-in/routes`.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { CODE_LIFETIME_MS, CODE_RESEND_MS } from '../sign-in/code.js';
import { ask, CallError, failureOf } from './request.js';

/** A code that was asked for: it opens a session only together with the request it was mailed for. */
interface ICodeRequest {
  email: string;
  requestId: string;
  askedAt: number;
  /** The server said that nothing can be opened with this one: its code is used up, or was never mailed. */
  over?: boolean;
}

interface IState {
  /** Newest first, and of every address: whoever mistypes theirs and comes back has a code under way. */
  requests: readonly ICodeRequest[];
  entering?: string | undefined;
}

export interface IMailedCodeOptions {
  /** The storage of this tab, where the requests outlive a reload; a browser may refuse it. */
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  key: string;
  /** The language of the mail. */
  locale: string;
  /** Takes up a code asked for before a reload. Only one form of a page does. */
  resumes: boolean;
}

export interface IMailedCode<TOpened> {
  /** The address whose code is to be typed; none while the form asks for the address. */
  entering: string | undefined;
  /** Seconds until asking again brings another mail. */
  wait: number;
  /** Mails a code, or goes on with the one that is on its way. */
  begin(address: string): Promise<void>;
  again(): Promise<void>;
  /** `more` is what the service wants to know besides. Refuses with `code_expired` when nothing is left to try. */
  open(code: string, more?: Readonly<Record<string, string>>): Promise<TOpened>;
  /** Back to the address. */
  other(): void;
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
/** Worth asking the server about, which decides. */
export const looksLikeAddress = (text: string): boolean => EMAIL_SHAPE.test(text);

const isRequest = (value: unknown): value is ICodeRequest => {
  const { email, requestId, askedAt } = (value ?? {}) as Partial<ICodeRequest>;
  return typeof email === 'string' && typeof requestId === 'string' && typeof askedAt === 'number';
};

/** Those of one address whose codes can still live, the newest first. */
function requestsOf(requests: readonly ICodeRequest[], email: string): ICodeRequest[] {
  const address = email.toLowerCase();
  const now = Date.now();
  return requests.filter(
    (one) => one.email.toLowerCase() === address && now - one.askedAt < CODE_LIFETIME_MS,
  );
}

const secondsToResend = ([newest]: readonly ICodeRequest[]): number =>
  newest ? Math.max(0, Math.ceil((newest.askedAt + CODE_RESEND_MS - Date.now()) / 1_000)) : 0;

/** Where the requests are kept while the mail is read; without one a reload forgets them. */
function keeper({ storage, key }: IMailedCodeOptions) {
  function keep(requests: readonly ICodeRequest[]): void {
    try {
      if (requests.some(({ over }) => !over)) storage().setItem(key, JSON.stringify(requests));
      else storage().removeItem(key);
    } catch {
      return;
    }
  }
  function kept(): ICodeRequest[] {
    let found: unknown;
    try {
      found = JSON.parse(storage().getItem(key) ?? '[]');
    } catch {
      // Not ours to read; asking for a code writes it anew.
    }
    const requests = Array.isArray(found) ? found.filter(isRequest) : [];
    const live = requests[0] ? requestsOf(requests, requests[0].email) : [];
    if (live.some(({ over }) => !over)) return live;
    keep([]);
    return [];
  }
  return { keep, kept };
}

/** Draws anew every second for as long as something counts down. */
function useSeconds(counting: boolean): void {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!counting) return undefined;
    const timer = setInterval(() => tick((count) => count + 1), 1_000);
    return () => clearInterval(timer);
  }, [counting]);
}

export function useMailedCode<TOpened>(options: IMailedCodeOptions): IMailedCode<TOpened> {
  const { locale, resumes } = options;
  const { keep, kept } = keeper(options);
  const [state, setState] = useState<IState>({ requests: [] });
  // What a request under way finds when its answer comes.
  const latest = useRef(state);
  const change = (next: Partial<IState>) => {
    latest.current = { ...latest.current, ...next };
    const { requests, entering } = latest.current;
    keep(entering === undefined ? [] : requestsOf(requests, entering));
    setState(latest.current);
  };
  // Not at the first render, which has to be the page as it may have been built ahead.
  useLayoutEffect(() => {
    const requests = resumes ? kept() : [];
    if (requests[0]) change({ requests, entering: requests[0].email });
  }, [resumes]);

  const { requests, entering } = state;
  const wait = entering === undefined ? 0 : secondsToResend(requestsOf(requests, entering));
  useSeconds(wait > 0);

  async function send(email: string): Promise<void> {
    const body = { email, locale };
    const { requestId } = await ask<{ requestId: string }>('POST', '/session/code', { body });
    const request = { email, requestId, askedAt: Date.now() };
    change({ requests: [request, ...latest.current.requests], entering: email });
  }

  /**
   * Which request the mail was for is not known, because the newest may have brought none. So those before
   * it are tried as well, but only while the answer is that there is no code to compare: a wrong one is a
   * spent try.
   */
  async function open(code: string, more: Readonly<Record<string, string>> = {}): Promise<TOpened> {
    const { entering: email = '' } = latest.current;
    const usable = requestsOf(latest.current.requests, email).filter(({ over }) => !over);
    for (const { requestId } of usable) {
      try {
        const body = { email, requestId, code, ...more };
        const opened = await ask<TOpened>('POST', '/session', { body });
        keep([]);
        return opened;
      } catch (error) {
        if (failureOf(error) !== 'code_expired') throw error;
        change({
          requests: latest.current.requests.map((one) =>
            one.requestId === requestId ? { ...one, over: true } : one,
          ),
        });
      }
    }
    throw new CallError('code_expired');
  }

  return {
    entering,
    wait,
    async begin(address) {
      // Another form of the page may have asked.
      const known = latest.current.requests.length > 0 ? latest.current.requests : kept();
      // Asking again within the minute brings no second mail, so the code under way is the one to type.
      if (secondsToResend(requestsOf(known, address)) > 0)
        change({ requests: known, entering: address });
      else await send(address);
    },
    again: () => send(entering ?? ''),
    open,
    other: () => change({ entering: undefined }),
  };
}
