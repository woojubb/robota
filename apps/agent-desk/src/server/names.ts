/** Names an agent may not take: the service's own and its guides', also as a copy. */
import { LOCALES } from '../shared/contract';
import { catalog } from './messages';

/** Characters that pass for a letter, each as the letter it imitates. */
const LOOKALIKES: Record<string, string> = {
  '0': 'o',
  '1': 'l',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  $: 's',
  '|': 'l',
  '\u0430': 'a',
  '\u0435': 'e',
  '\u043e': 'o',
  '\u0440': 'p',
  '\u0441': 'c',
  '\u0442': 't',
  '\u0445': 'x',
  '\u0443': 'y',
  '\u043a': 'k',
  '\u043c': 'm',
  '\u043d': 'h',
  '\u0432': 'b',
  '\u03bf': 'o',
  '\u03b1': 'a',
  '\u03c1': 'p',
  '\u03c4': 't',
  '\u0280': 'r',
  '\u1d0f': 'o',
  '\u0299': 'b',
  '\u1d1b': 't',
  '\u1d00': 'a',
  '\u1d04': 'c',
  '\u1d05': 'd',
  '\u1d07': 'e',
  '\u0262': 'g',
  '\u029c': 'h',
  '\u026a': 'i',
  '\u1d0a': 'j',
  '\u1d0b': 'k',
  '\u029f': 'l',
  '\u1d0d': 'm',
  '\u0274': 'n',
  '\u1d18': 'p',
  '\u1d1c': 'u',
  '\u1d20': 'v',
  '\u1d21': 'w',
  '\u028f': 'y',
  '\u1d22': 'z',
};
/** Dots that join the parts of a Korean word in some writing, dropped before anything else. */
const JOINERS = /[\u318d\u00b7\u30fb\u2027\u2122\u00ae\u00a9\u2120]/gu;
const HANGUL_SYLLABLE = /[\uac00-\ud7a3]/u;

/** The words of a name: normalized, without invisible or combining characters, look-alikes made plain. */
function wordsOf(name: string): string[] {
  const plain = [...name.replace(JOINERS, '').normalize('NFKC')]
    .map((char) =>
      HANGUL_SYLLABLE.test(char) ? char : char.normalize('NFD').replace(/[\p{M}\p{Cf}]/gu, ''),
    )
    .join('')
    .toLowerCase();
  return plain
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '')
    .map((word) => [...word].map((char) => LOOKALIKES[char] ?? char).join(''));
}

const service = LOCALES.flatMap((locale) => catalog(locale).reserved.service).map((entry) =>
  wordsOf(entry).join(''),
);
const claims = LOCALES.flatMap((locale) => catalog(locale).reserved.claims).map((entry) =>
  wordsOf(entry).join(''),
);

/** Whether a text is made only of words that claim to be the service's. */
function claimsOnly(rest: string): boolean {
  if (rest === '') return false;
  const from = (at: number): boolean =>
    at === rest.length ||
    claims.some((claim) => claim !== '' && rest.startsWith(claim, at) && from(at + claim.length));
  return from(0);
}

const guides = LOCALES.flatMap((locale) => catalog(locale).reserved.guides).map((entry) =>
  wordsOf(entry).join(' '),
);

/**
 * Whether a name would pass for the service or one of its guides. Whole words are compared, so
 * "Robot Academy" and "Robo Taxi" are free; letters spread out ("r o b o t a") count as one word only
 * when every part is a single letter. The guides keep their own names.
 */
export function isReservedName(name: string, options: { allowGuides?: boolean } = {}): boolean {
  const words = wordsOf(name);
  for (const reserved of service) {
    if (words.includes(reserved)) return true;
    // Runs of single letters make one word.
    let run = '';
    for (const word of [...words, '']) {
      if ([...word].length === 1) {
        run += word;
        continue;
      }
      if (run.includes(reserved)) return true;
      run = '';
    }
  }
  // Without the spaces: "RobotaDesk" is the service's name with a word that claims to be it.
  const joined = words.join('');
  for (const reserved of service) {
    if (joined === reserved) return true;
    if (joined.startsWith(reserved) && claimsOnly(joined.slice(reserved.length))) return true;
    if (joined.endsWith(reserved) && claimsOnly(joined.slice(0, -reserved.length))) return true;
  }
  return (
    !options.allowGuides &&
    (guides.includes(words.join(' ')) ||
      guides.some((guide) => guide.replace(/ /gu, '') === joined))
  );
}
