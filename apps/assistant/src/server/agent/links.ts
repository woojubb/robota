/**
 * Where an answer may lead. A page the run has read can ask it to write a link that carries something of the
 * person out, so after that only the addresses it was given may stand in an answer, and exactly as they were
 * given: what the model adds to one, also behind a "#", is not kept.
 */

/** Where the one address stands that a text means; `undefined` when it is none of the known ones. */
export type TLead = (address: string) => string | undefined;

export const ADDRESS = /(?:https?:\/\/|www\.)[^\s<>\uE000\uE001]+/giu;
/** Signs and Korean particles that stand right behind an address and do not belong to it. */
const SIGNS = /[.,!?;:)\]}'"*_~`\u2019\u201D\u2026]+$/u;
const PARTICLE = /(?<=[!-~])\p{Script=Hangul}{1,3}$/u;

const whole = (address: string): string =>
  /^https?:\/\//iu.test(address) ? address : `https://${address}`;

function unescaped(text: string): string {
  try {
    return decodeURI(text);
  } catch {
    // allow-fallback: an address with a broken escape is compared as it stands
    return text;
  }
}

/** The scheme, the case of the host, slashes at the end, escapes and the part after "#" do not count. */
function keyOf(address: string): string | undefined {
  if (!URL.canParse(whole(address))) return undefined;
  const { host, pathname, search } = new URL(whole(address));
  return `${host}${unescaped(pathname.replace(/\/+$/u, ''))}${unescaped(search)}`;
}

export function leadsTo(known: readonly string[]): TLead {
  const places = new Map(known.map((address) => [keyOf(address), whole(address)]));
  return (address) => {
    const key = keyOf(address);
    return key === undefined ? undefined : places.get(key);
  };
}

/** An address in a text as it is shown, and what stood behind it: a known one whole, of another its host. */
export function addressAndRest(found: string, lead: TLead | undefined): [string, string] {
  const candidates = [found];
  for (const ending of [SIGNS, PARTICLE, SIGNS])
    candidates.push((candidates.at(-1) ?? '').replace(ending, ''));
  const bare = candidates.at(-1) ?? '';
  if (!lead) {
    const kept = found.replace(/[*~`]+$/u, '');
    return [kept, found.slice(kept.length)];
  }
  for (const candidate of candidates) {
    const place = lead(candidate);
    if (place) return [place, found.slice(candidate.length)];
  }
  const host = URL.canParse(whole(bare)) ? new URL(whole(bare)).hostname : '';
  return [host, found.slice(bare.length)];
}
