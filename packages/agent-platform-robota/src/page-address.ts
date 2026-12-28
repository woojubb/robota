/**
 * Which addresses an agent may open. A page it reads can tell it to open another address with something
 * private in it, so the agent chooses only among addresses its searches returned and addresses the person
 * wrote, and what is opened is the address as it stood there, never the agent's own spelling of it.
 */

/** Names that mean something only inside a network, whatever they resolve to. */
const INTERNAL_ZONES = ['internal', 'local', 'localhost', 'home.arpa'];
/** Longer ones are not looked for in what the person wrote. */
const MAX_ADDRESS_CHARS = 2_048;
/** The most characters taken for a particle or punctuation glued to the end of an address. */
const MAX_GLUED_CHARS = 40;

/** Whether a host name belongs to a private network; a reader refuses these on every redirect too. */
export function isInternalName(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.+$/, '');
  return INTERNAL_ZONES.some((zone) => name === zone || name.endsWith(`.${zone}`));
}

/**
 * A page's address as it is asked for, over https and without its fragment; undefined for one that is
 * never opened: credentials, a port, an IP address, a name without a dot or of a private network.
 */
export function pageAddress(text: string): URL | undefined {
  const url = parse(/^\s*https?:/i.test(text) ? text : `https://${text}`);
  if (!url || url.username || url.password || url.port) return undefined;
  const labels = url.hostname.split('.');
  // The URL standard writes every form of an IPv4 address as four numbers, and IPv6 in brackets.
  const isIp = url.hostname.startsWith('[') || labels.every((label) => /^\d+$/.test(label));
  if (isIp || labels.length < 2 || labels.includes('') || isInternalName(url.hostname))
    return undefined;
  url.protocol = 'https:';
  url.hash = '';
  return url;
}

/**
 * The address to open when the agent asks for `asked`: the one among `found` (what searches returned) and
 * in `said` (what the person wrote) that is the same address, or undefined when there is none.
 */
export function openableAddress(
  asked: string,
  known: { found: readonly string[]; said: readonly string[]; httpsOnly?: boolean },
): URL | undefined {
  const url = pageAddress(asked);
  if (!url) return undefined;
  const key = keyOf(url);
  const same = (address: string): URL | undefined => {
    if (known.httpsOnly && !/^https:\/\//i.test(address)) return undefined;
    const candidate = pageAddress(address);
    return candidate && keyOf(candidate) === key ? candidate : undefined;
  };
  for (const address of known.found) {
    const match = same(address);
    if (match) return match;
  }
  for (const text of known.said)
    for (const address of writtenAddresses(text, url.href.length)) {
      const match = same(address);
      if (match) return match;
    }
  return undefined;
}

/** The URL standard encodes what is not ASCII, so a decoded path and its encoded form have one key. */
const keyOf = (url: URL): string =>
  `${url.hostname}${url.pathname}${url.search}`.replace(/%[0-9a-f]{2}/gi, (escape) =>
    escape.toUpperCase(),
  );

/** Where the words of a text part, and where an address begins right after a letter or a link's text. */
const BETWEEN = /[\s"<>`]+|(?<=[^\x21-\x7e]|\]\()(?=https?:\/\/)/i;
/** The dot of a host name, which no address is without. */
const HOST_DOT = /[\p{L}\p{M}\p{N}]\.[\p{L}\p{N}]/u;
/** What ends a sentence or a markup, and letters such as a Korean particle, may be glued to an address. */
const GLUED = /[^\x21-\x7e]|[.,;:!?'()[\]{}|*~]/;

/**
 * The addresses a text may mean, but none longer than the one looked for (`longest`), so a long text is
 * not parsed over and over: each one whole, then without what may only be glued to its end. Nothing is cut off an address before an ASCII letter, digit or sign that goes
 * on with it. A path that ends in Korean cannot be told from one with a particle, so its beginning counts
 * too: still the person's words.
 */
function* writtenAddresses(text: string, longest: number): Generator<string> {
  for (const word of text.split(BETWEEN)) {
    const [address = ''] = addressIn(word).split('#');
    if (address.length > MAX_ADDRESS_CHARS || !HOST_DOT.test(address)) continue;
    const least = Math.max(address.length - MAX_GLUED_CHARS, 1);
    for (let end = address.length; end >= least; end -= 1) {
      if (end <= longest) yield address.slice(0, end);
      if (!GLUED.test(address[end - 1] ?? '')) break;
    }
  }
}

/** The word from where its address begins: after a label or a bracket, but not inside another address. */
function addressIn(word: string): string {
  const scheme = word.search(/https?:\/\//i);
  if (scheme >= 0 && !HOST_DOT.test(word.slice(0, scheme))) return word.slice(scheme);
  return word.replace(/^[^./?#@]*[:=([{|*',;]/, '');
}

function parse(text: string): URL | undefined {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}
