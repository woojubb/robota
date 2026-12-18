/** The address of a web page as people type it, with or without `https://`, or nothing when it is not one. */
export function pageAddress(typed: string): string | undefined {
  const value = typed.trim();
  const address = /^[a-z][a-z\d+.-]*:\/\//iu.test(value) ? value : `https://${value}`;
  if (!URL.canParse(address)) return undefined;
  const { protocol, hostname } = new URL(address);
  return /^https?:$/u.test(protocol) && /[^.]\.[^.]/u.test(hostname) ? address : undefined;
}
