/** Where dots in the local part make no other mailbox, under either of the service's two names. */
const DOTLESS = new Set(['gmail.com', 'googlemail.com']);

/**
 * One form for the addresses that reach one mailbox: without a plus tag and, for the service that ignores
 * them, without dots. It is only for telling whether two addresses are one person's, when counting their
 * day or keeping out who was banned; an account is found, mailed and signed in by its address as given.
 */
export function mailboxOf(email: string): string {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf('@');
  const domain = address.slice(at + 1);
  const dotless = DOTLESS.has(domain);
  const local = address.slice(0, at);
  const untagged = local.replace(/(?<=.)\+.*$/, '');
  return `${dotless ? untagged.replaceAll('.', '') : untagged}@${dotless ? 'gmail.com' : domain}`;
}
