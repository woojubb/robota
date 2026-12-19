/** The cookie that holds a session: unreadable to scripts, and bound to the host that set it. */
import { isLoopbackHost } from '../http/https.js';

/** The service's own choice, one value for the cookie and for the store behind it. */
export interface ISessionLife {
  lifetimeMs: number;
  /** Whether a session that is used lasts its whole lifetime again. */
  renewed: boolean;
}

export interface ISessionCookies {
  name(url: URL): string;
  /** The `Set-Cookie` value that opens a session. */
  issue(url: URL, token: string): string;
  /** The `Set-Cookie` value that ends it in the browser. */
  clear(url: URL): string;
  /** The token a request brings, when it has the shape of one. */
  read(request: Request, url: URL): string | undefined;
  /** Where sessions are renewed, the `Set-Cookie` value that keeps the cookie as long as its session. */
  renew(request: Request, url: URL): string | undefined;
}

/** `name` is the service's own; changing it signs everyone out. */
export function sessionCookies(name: string, session: ISessionLife): ISessionCookies {
  // Plain, non-secure cookies only on http loopback, where a browser would drop a secure one.
  const isPlain = (url: URL) => url.protocol === 'http:' && isLoopbackHost(url.hostname);
  const nameOf = (url: URL) => (isPlain(url) ? name : `__Host-${name}`);
  const cookie = (url: URL, value: string, seconds: number) =>
    `${nameOf(url)}=${value}; Max-Age=${seconds}; Path=/; HttpOnly; SameSite=Lax${isPlain(url) ? '' : '; Secure'}`;
  const issue = (url: URL, token: string) => cookie(url, token, session.lifetimeMs / 1000);
  function read(request: Request, url: URL): string | undefined {
    for (const part of (request.headers.get('cookie') ?? '').split(';')) {
      const index = part.indexOf('=');
      if (index > 0 && part.slice(0, index).trim() === nameOf(url)) {
        const value = part.slice(index + 1).trim();
        return /^[A-Za-z0-9_-]{20,100}$/u.test(value) ? value : undefined;
      }
    }
    return undefined;
  }
  return {
    name: nameOf,
    issue,
    clear: (url) => cookie(url, '', 0),
    read,
    renew(request, url) {
      const token = session.renewed ? read(request, url) : undefined;
      return token && issue(url, token);
    },
  };
}
