/**
 * What to count a visitor by: an IPv4 address, or the /56 an IPv6 address is in (a connection is often
 * given a /56 or /64 and could otherwise take a fresh allowance with every address in it).
 */
export function networkOf(address: string): string {
  if (!address.includes(':')) return address;
  const embedded = /:(\d+\.\d+\.\d+\.\d+)$/u.exec(address)?.[1];
  if (embedded) return embedded;
  const [head = '', tail] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0');
  const groups = tail === undefined ? left : [...left, ...gap, ...right];
  const parsed = groups.map((group) => Number.parseInt(group, 16) || 0);
  // The /56 keeps the first three groups and the first byte of the fourth.
  return `${[...parsed.slice(0, 3), (parsed[3] ?? 0) & 0xff00].map((group) => group.toString(16)).join(':')}::/56`;
}
