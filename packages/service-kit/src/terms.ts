/**
 * The words of a text as a search compares them. Words of spaced scripts are taken as words; Hangul, Han
 * and Kana as character pairs, so a noun still matches with a particle attached.
 */

const CJK = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const RUN =
  /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[\p{L}\p{N}]+/gu;
const STOP_WORDS = new Set(
  'a an the and or of to in on at for is are was were be do does did i you he she it we they me my your what which who how when where why can could would should will with about this that these those there any some not no if as by from'.split(
    ' ',
  ),
);

function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('es') && /(?:s|x|z|ch|sh)es$/u.test(word))
    return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** The terms of a text: stems of words, and pairs of characters (one character alone) of CJK runs. */
export function terms(value: string): string[] {
  const out: string[] = [];
  for (const [run] of value.normalize('NFKC').toLowerCase().matchAll(RUN)) {
    if (CJK.test(run)) {
      const chars = [...run];
      if (chars.length === 1) out.push(chars[0] ?? '');
      for (let index = 0; index + 1 < chars.length; index += 1)
        out.push(`${chars[index]}${chars[index + 1]}`);
    } else if (!STOP_WORDS.has(run)) {
      out.push(stem(run));
    }
  }
  return out;
}
