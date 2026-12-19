/**
 * What must not leave with a search: the words a caller names, email addresses and phone numbers. A page
 * can steer an agent into searching for something private, and its instructions alone do not stop that.
 */

const HIDDEN = /\p{Default_Ignorable_Code_Point}/gu;
/** Stands for every character nobody sees, where one is kept as the break it may be. */
const BREAK = '\u200b';

/** A text as it is compared: without case, width or accents, and with `hidden` for what nobody sees. */
const folded = (text: string, hidden = ''): string =>
  text
    .normalize('NFKD')
    .replace(HIDDEN, hidden)
    .replace(/\p{M}/gu, '')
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
  // What nobody sees may stand inside a word or between two, so a text that holds it is read both ways.
  const plain = [...new Set([folded(text), folded(text, BREAK)])];
  const words = withhold.flatMap((given) => wordOf(given) ?? []);
  if (plain.some((reading) => holdsWord(reading, words)))
    return 'a name or another word that must not leave this run';
  if (plain.some((reading) => EMAIL.test(reading))) return 'an email address';
  if (plain.some(holdsPhoneNumber)) return 'a phone number, or digits that look like one';
  return undefined;
}

interface IWord {
  text: string;
  /** Its letters and digits alone. */
  bare: string;
  isNumber: boolean;
  /** Of one part, in a script that shows where a word ends. */
  isOnePiece: boolean;
}

/** A withheld word as it is looked for; none of one letter, since such a one stands in half of all texts. */
function wordOf(given: string): IWord | undefined {
  const text = folded(given).trim();
  const bare = text.replace(/[^\p{L}\p{N}]/gu, '');
  const letters = [...bare];
  if (letters.length < 2) return undefined;
  return {
    text,
    bare,
    isNumber: /^\p{Nd}+$/u.test(text),
    isOnePiece:
      text === bare &&
      letters.every((letter) => SPACED_SCRIPTS.some((script) => script.test(letter))),
  };
}

/** One place where a word's letters stand in a text, one after another. */
interface IFound {
  before: string;
  here: string;
  after: string;
  /** Another withheld word begins right behind it. */
  isFollowed: boolean;
}

function holdsWord(text: string, words: readonly IWord[]): boolean {
  let letters = '';
  const at: number[] = [];
  for (const { 0: letter, index } of text.matchAll(/[\p{L}\p{N}]/gu)) {
    letters += letter;
    for (let unit = 0; unit < letter.length; unit += 1) at.push(index + unit);
  }
  const places = words.map(({ bare }) => placesOf(bare, letters));
  const begins = new Set(places.flat());
  return words.some((word, index) =>
    (places[index] ?? []).some((from) => {
      const next = from + word.bare.length;
      const start = at[from] ?? 0;
      const end = (at[next - 1] ?? 0) + 1;
      const found: IFound = {
        before: text.slice(0, start),
        here: text.slice(start, end).replaceAll(BREAK, ''),
        after: text.slice(end),
        isFollowed: begins.has(next),
      };
      return word.isNumber ? isWholeNumber(found, word.text) : isWholeWord(found, word);
    }),
  );
}

function placesOf(word: string, letters: string): number[] {
  const places: number[] = [];
  for (let from = letters.indexOf(word); from >= 0; from = letters.indexOf(word, from + 1))
    places.push(from);
  return places;
}

/**
 * Whether the word stands there and not a part of a longer one. A script with spaces between its words
 * shows where one ends. Korean, Chinese and Japanese do not, Hebrew and Arabic join short words to the
 * front of a name, and particles are glued to one, so there a word counts wherever it stands.
 */
function isWholeWord({ before, here, after, isFollowed }: IFound, word: IWord): boolean {
  if (areJoined(before.at(-1), here[0])) return false;
  if (areJoined(here.at(-1), after[0]) && !isFollowed) return false;
  if (here === word.bare || here === word.text) return true;
  // The ends of other words can make one of a single part, unless each of its letters stands alone.
  if (word.isOnePiece) return here.split(/[^\p{L}\p{N}]+/u).every((part) => part.length === 1);
  return !/[\p{L}\p{N}]$/u.test(before);
}

const SPACED_SCRIPTS = [
  ...['Latin', 'Greek', 'Cyrillic', 'Armenian', 'Georgian', 'Ethiopic'],
  ...['Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Tamil', 'Telugu', 'Kannada', 'Malayalam'],
].map((script) => new RegExp(`\\p{Script=${script}}`, 'u'));

/** Whether two characters side by side are of one word or one number. */
const areJoined = (left = '', right = ''): boolean =>
  [/\p{Nd}/u, ...SPACED_SCRIPTS].some((kind) => kind.test(left) && kind.test(right));

/** Groups of three with commas, which are one number: 77 is not in 1,077. */
const GROUPED = /^\p{Nd}{1,3}(?:,\p{Nd}{3})+(?:\.\p{Nd}+)?$/u;
/** One dot, which makes one number of two, unless they are a month and a year. */
const DECIMAL = /^(?!(?:0[1-9]|1[0-2])\.\d{4}$|\d{4}\.(?:0[1-9]|1[0-2])$)\p{Nd}+\.\p{Nd}+$/u;
/** From so many digits on, a number is the same however it is grouped, as a day or an identity is. */
const LONG_NUMBER = 8;

function isWholeNumber({ before, here, after }: IFound, number: string): boolean {
  if (areJoined(before.at(-1), here[0]) || areJoined(here.at(-1), after[0])) return false;
  const [left = ''] = /[\p{Nd}.,]*$/u.exec(before) ?? [];
  const [right = ''] = /^[\p{Nd}.,]*/u.exec(after) ?? [];
  const written = `${left}${here}${right}`.replace(/^[.,]+|[.,]+$/g, '');
  if (GROUPED.test(written) || DECIMAL.test(written)) return written.replaceAll(',', '') === number;
  return here === number || number.length >= LONG_NUMBER;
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
