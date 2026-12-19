/**
 * The words of a text as a search compares them. Words of spaced scripts are taken as words; Hangul, Han
 * and Kana as character pairs, so a noun still matches with a particle attached. Where the script changes
 * inside one run, as in a foreign name or a number with a particle, each part is taken in its own way.
 */

const CJK = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const RUN = /[\p{L}\p{N}]+/gu;
const PART =
  /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|(?:(?![\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}])+/gu;
/** A number or a single letter. */
const COUNTED = /^(?:\p{N}+|[a-z])$/u;
const STOP_WORDS = new Set(
  'a an the and or of to in on at for is are was were be do does did i you he she it we they me my your what which who how when where why can could would should will with about this that these those there any some not no if as by from'.split(
    ' ',
  ),
);

function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  // "cookie" and "cookies" have to meet as "party" and "parties" do.
  if (word.length > 4 && word.endsWith('ie')) return `${word.slice(0, -2)}y`;
  if (word.length > 4 && word.endsWith('es') && /(?:s|x|z|ch|sh)es$/u.test(word))
    return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** The terms of a text: stems of words, and pairs of characters (one that stands alone) of CJK. */
export function terms(value: string): string[] {
  const out: string[] = [];
  for (const [run] of value.normalize('NFKC').toLowerCase().matchAll(RUN)) {
    const parts = [...run.matchAll(PART)].map(([part]) => [...part]);
    parts.forEach((chars, at) => {
      const before = parts[at - 1]?.join('') ?? '';
      // Together they say more: an hour, a floor, a blood type. After a name it is only a particle.
      if (COUNTED.test(before)) out.push(`${before.at(-1)}${chars[0]}`);
      if (!CJK.test(chars[0] ?? '')) {
        const word = chars.join('');
        if (!STOP_WORDS.has(word)) out.push(stem(word));
        return;
      }
      if (parts.length === 1 && chars.length === 1) out.push(chars[0] ?? '');
      for (let index = 0; index + 1 < chars.length; index += 1)
        out.push(`${chars[index]}${chars[index + 1]}`);
    });
  }
  return out;
}
