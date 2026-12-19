/** Bounding and cleaning the text people send: counted in code points, never cut mid-character. */

export function wellFormed(value: string): string {
  return value.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu,
    '\uFFFD',
  );
}

export function codePoints(value: string): number {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
}

/** The first `max` code points. */
export function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  return [...value].slice(0, max).join('');
}

/**
 * What Unicode itself calls ignorable: zero-width characters, signs of direction, tags, variation selectors,
 * soft hyphens and blank letters. Then what is just as blank without being called so.
 */
const HIDDEN = '[\\p{Default_Ignorable_Code_Point}\\uFFF9-\\uFFFB\\u2800\\u{1D159}]';
const HAS_HIDDEN = new RegExp(HIDDEN, 'u');
/** An emoji, whose joiners and selectors a reader does see, or something hidden that belongs to none. */
const EMOJI_OR_HIDDEN = new RegExp(`(\\p{RGI_Emoji})|${HIDDEN}`, 'gv');

/**
 * Takes out what a reader cannot see, so that what somebody agrees to is all there is. Anything but a text
 * stays what it is. Control characters are left to the functions that make lines.
 */
export function visible<T>(value: T): T {
  if (typeof value !== 'string' || !HAS_HIDDEN.test(value)) return value;
  return value.replace(EMOJI_OR_HIDDEN, (_found, emoji?: string) => emoji ?? '') as T;
}

/** One line: control characters become spaces, runs of whitespace collapse, the ends are trimmed. */
export function oneLine(value: string): string {
  return wellFormed(value)
    .replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Several lines: line breaks stay (at most one blank line), other control characters collapse. */
export function multiLine(value: string): string {
  return wellFormed(value)
    .replace(/\r\n?/gu, '\n')
    .replace(/[^\P{Cc}\n]/gu, ' ')
    .replace(/\u2028|\u2029/gu, '\n')
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/ ?\n ?/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

/** Clean text bounded by `max` code points: `undefined` when it is empty (and not allowed) or too long. */
export function bounded(
  value: unknown,
  max: number,
  options: { multiline?: boolean; allowEmpty?: boolean } = {},
): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = options.multiline ? multiLine(value) : oneLine(value);
  if (clean === '' && !options.allowEmpty) return undefined;
  return codePoints(clean) > max ? undefined : clean;
}

/** Text safe inside an HTML text node or a quoted attribute. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');
}

const EMAIL =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/u;

/** The address in its one stored form, or `undefined` when it is not a plain mailbox. */
export function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return undefined;
  return email;
}

/** Fills `{name}` placeholders. */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/gu, (whole, key: string) => values[key] ?? whole);
}

/** A named or fixed-offset time zone this runtime knows. */
export function validTimeZone(zone: string | undefined): zone is string {
  if (
    zone === undefined ||
    zone.length > 64 ||
    !(/^[A-Za-z][A-Za-z0-9_+\-/]*$/u.test(zone) || /^[+-](?:[01]\d|2[0-3]):[0-5]\d$/u.test(zone))
  )
    return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Where someone is likely to be, when the page says nothing. */
export function defaultTimeZone(locale: 'en' | 'ko'): string {
  return locale === 'ko' ? 'Asia/Seoul' : 'UTC';
}
