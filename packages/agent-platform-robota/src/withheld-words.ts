/**
 * What must not leave with a search: the words a caller names, email addresses and phone numbers. A page
 * can steer an agent into searching for something private, and its instructions alone do not stop that.
 */

/** A letter of the text as compared: without case, width, accents or characters nobody sees. */
const folded = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, '')
    .normalize('NFC')
    .toLowerCase();

const EMAIL = /[^\s@]\s*@\s*[\p{L}\p{N}-]+(?:\s*\.\s*[\p{L}\p{N}-]+)*\s*\.\s*\p{L}{2}/u;

/** Digits with nothing but signs and spaces between them. */
const DIGITS = /\+?\p{Nd}(?:[^\p{L}\p{N}]*\p{Nd})*/gu;
const PHONE_DIGITS = 7;
/**
 * What is a phone number even where its parts could be years or a currency stands behind it: an area code
 * that begins with 0 and two groups, or a Korean mobile number written without that 0.
 */
const PHONE =
  /(?<!\d[^\p{L}\p{N}]*)0\d{1,2}[^\p{L}\p{N}]*\d{3,4}[^\p{L}\p{N}]*\d{4}(?!\d)|(?<!\d)10([-.]?)\d{4}\1\d{4}(?!\d)/u;
const YEAR = '(?:19|20)\\d{2}';
/** A part of dates and times: one or two digits, a year, or a day written as 20261219. */
const DATE_PART = new RegExp(
  `^(?:\\d{1,2}|${YEAR}(?:(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01]))?)$`,
);
/** Won, dollar, yen and euro in Korean, then their names and codes in English. */
const CURRENCY =
  '(?:\\p{Sc}|\\uc6d0|\\ub2ec\\ub7ec|\\uc5d4|\\uc720\\ub85c|(?:won|krw|dollars?|usd|yen|jpy|euros?|eur)(?![a-z]))';
const AMOUNT = '[1-9](?:\\d*|\\d{0,2}(?:[., ]\\d{3})+)(?:[.,]\\d{1,2})?';
/** Amounts of money, and numbers grouped by commas, which no phone number is. */
const AMOUNTS = [
  /(?<![\d,])[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?(?!,?\d)/gu,
  new RegExp(`\\p{Sc}\\s*${AMOUNT}(?![ .-]*\\d)`, 'gu'),
  new RegExp(`(?<!\\d)${AMOUNT}\\s*${CURRENCY}`, 'gu'),
];

/** The kind of private word `text` holds, as the agent is told of it; undefined when it holds none. */
export function privateKindIn(text: string, withhold: readonly string[]): string | undefined {
  const plain = folded(text);
  const parts = plain.split(/[^\p{L}\p{N}]+/u);
  if (withhold.some((word) => holds(plain, parts, folded(word))))
    return 'a name or another word that must not leave this run';
  if (EMAIL.test(plain)) return 'an email address';
  if (holdsPhoneNumber(plain)) return 'a phone number, or digits that look like one';
  return undefined;
}

/**
 * Whether the text holds the word: anywhere as it stands, since a particle may be glued to a name, or
 * with signs and spaces between its letters, where it begins a word and, unless it is Korean, ends one.
 */
function holds(text: string, parts: readonly string[], word: string): boolean {
  const letters = word.replace(/[^\p{L}\p{N}]/gu, '');
  // One letter, such as a family name of one syllable, stands in half of all texts.
  if ([...letters].length < 2) return false;
  if (text.includes(word) || text.includes(letters)) return true;
  const isKorean = /[\uac00-\ud7a3]$/.test(letters);
  return parts.some((_part, first) => {
    let joined = '';
    for (let at = first; at < parts.length && joined.length < letters.length; at += 1)
      joined += parts[at];
    return isKorean ? joined.startsWith(letters) : joined === letters;
  });
}

function holdsPhoneNumber(text: string): boolean {
  if (PHONE.test(text)) return true;
  const rest = AMOUNTS.reduce((left, amount) => left.replace(amount, ' x '), text);
  return (rest.match(DIGITS) ?? []).some((run) => {
    if ((run.match(/\p{Nd}/gu) ?? []).length < PHONE_DIGITS) return false;
    // A leading + leaves an empty part, so an international number is never taken for a date.
    const parts = run.split(/\D+/);
    const isDate =
      parts.every((part) => DATE_PART.test(part)) && parts.some((part) => part.length >= 4);
    return !isDate;
  });
}
