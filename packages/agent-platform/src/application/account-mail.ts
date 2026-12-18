import { hmacSign, secretsEqual } from '../kernel/ids.js';
import type { IMail, IMailer, TDefer, TReportError } from './ports.js';
import type { IAccountState } from './services.js';

/** What a mailed link is for. It is signed, so a link for one purpose does nothing for another. */
export type TLinkPurpose = 'confirm' | 'reset';

const LIFETIME_MS: Record<TLinkPurpose, number> = {
  confirm: 24 * 60 * 60_000,
  reset: 60 * 60_000,
};
const LIFETIME_TEXT: Record<TLinkPurpose, string> = { confirm: '24 hours', reset: '1 hour' };

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The console's own address as configured, never read from a request: a link built from the host header
 * could be pointed at a stranger's site. https, or http on a loopback host for local work; no query or
 * hash, since the links add their own fragment. Returns it without a trailing slash.
 */
export function checkPublicUrl(publicUrl: string): string {
  if (!URL.canParse(publicUrl)) throw new Error('The account mail public URL is not a URL');
  const url = new URL(publicUrl);
  const secure =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!secure) throw new Error('The account mail public URL must be https (http only on loopback)');
  if (publicUrl.includes('?') || publicUrl.includes('#') || url.username || url.password)
    throw new Error('The account mail public URL takes no query, hash or credentials');
  return publicUrl.replace(/\/+$/, '');
}

const escapeHtml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

export interface IAccountMailOptions {
  mailer: IMailer;
  publicUrl: string;
  /** Signs the links (at least 32 characters). */
  secret: string;
  /** Named in every subject. */
  title: string;
  now?: () => number;
  defer?: TDefer;
  report?: TReportError;
}

/**
 * The mails an account needs and the links in them. A link names the account and the session version it
 * was issued for, so using it, or replacing the password, ends it; the data host checks the version.
 */
export class AccountMail {
  private readonly base: string;
  private readonly now: () => number;

  constructor(private readonly options: IAccountMailOptions) {
    if (options.secret.length < 32)
      throw new Error('Account mail needs a session secret of at least 32 characters');
    this.base = checkPublicUrl(options.publicUrl);
    this.now = options.now ?? Date.now;
  }

  private async sign(purpose: TLinkPurpose, claim: string): Promise<string> {
    return hmacSign(this.options.secret, `account-link.${purpose}.${claim}`);
  }

  async link(purpose: TLinkPurpose, account: IAccountState): Promise<string> {
    const claim = `${account.id}.${account.sessionVersion}.${this.now() + LIFETIME_MS[purpose]}`;
    return `${this.base}/#/${purpose}/${claim}.${await this.sign(purpose, claim)}`;
  }

  /** The account and version a token was issued for, or undefined when it is forged, foreign or expired. */
  async open(
    purpose: TLinkPurpose,
    token: string,
  ): Promise<{ accountId: string; sessionVersion: number } | undefined> {
    const parts = token.split('.');
    if (parts.length !== 4) return undefined;
    const [id = '', version = '', expires = '', signature = ''] = parts;
    if (!/^\d+$/.test(version) || !/^\d+$/.test(expires) || Number(expires) <= this.now())
      return undefined;
    const valid = await secretsEqual(
      signature,
      await this.sign(purpose, `${id}.${version}.${expires}`),
    );
    return valid ? { accountId: id, sessionVersion: Number(version) } : undefined;
  }

  confirmation(account: IAccountState): Promise<void> {
    return this.deliver(async () => {
      const link = await this.link('confirm', account);
      const { title } = this.options;
      return compose(account.email, `Confirm your email address for ${title}`, [
        `Choose a password to finish creating your ${title} account.`,
        link,
        `This link works once and for ${LIFETIME_TEXT.confirm}. If you did not ask for it, you can ignore this message.`,
      ]);
    });
  }

  alreadyRegistered(account: IAccountState): Promise<void> {
    return this.deliver(async () => {
      const { title } = this.options;
      return compose(account.email, `You already have a ${title} account`, [
        `Someone, perhaps you, tried to create a ${title} account with this address, which already has one.`,
        `Sign in: ${this.base}/#/sign-in`,
        `Forgot your password: ${this.base}/#/forgot`,
        'If you did not ask for this, you can ignore this message.',
      ]);
    });
  }

  reset(account: IAccountState): Promise<void> {
    return this.deliver(async () => {
      const link = await this.link('reset', account);
      const { title } = this.options;
      return compose(account.email, `Reset your ${title} password`, [
        `Use this link to choose a new password for your ${title} account.`,
        link,
        `This link works once and for ${LIFETIME_TEXT.reset}. If you did not ask for it, you can ignore this message.`,
      ]);
    });
  }

  /**
   * Sending never delays or changes the answer: with `defer` the work runs on after the response,
   * without it the answer waits but a failure is swallowed. Failures are reported with no address or
   * link in them.
   */
  private deliver(build: () => Promise<IMail>): Promise<void> {
    const work = (async () => {
      try {
        await this.options.mailer.send(await build());
      } catch (error) {
        this.options.report?.(error, 'mail');
      }
    })();
    if (this.options.defer) {
      this.options.defer(work);
      return Promise.resolve();
    }
    return work;
  }
}

/** Plain text and the same words as html; a line that is a link becomes one. */
function compose(to: string, subject: string, lines: string[]): IMail {
  const text = lines.join('\n\n');
  const html = lines
    .map((line) => {
      const link = /^(?:[A-Za-z ]+: )?(https?:\/\/\S+)$/.exec(line);
      const url = link?.[1];
      if (!url) return `<p>${escapeHtml(line)}</p>`;
      const label = line.slice(0, line.length - url.length);
      return `<p>${escapeHtml(label)}<a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`;
    })
    .join('');
  return { to, subject, text, html };
}
