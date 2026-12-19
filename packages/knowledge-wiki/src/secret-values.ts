/**
 * Whether a text carries a secret, judged by the value and not by the words around it. Text that people
 * and agents write about their affairs is full of the vocabulary of secrets ("password", "token", "key": a
 * sign-in notice is the usual example), and nothing is wrong with keeping it.
 */
import ko from './locales/ko.json';

const VOCABULARY: readonly RegExp[] = [
  // Letter boundaries rather than \b, so `aws_secret_access_key=` and `API_KEY=` still match.
  /(?<![a-z])(api[_-]?key|secret|token|password|private key)(?![a-z])/i,
  new RegExp(ko.secretWords.join('|'), 'u'),
];
const CREDENTIAL =
  /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36}|[rs]k_live_[A-Za-z0-9]{16,})/;
const SIGNED_TOKEN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
const CARD_NUMBER = /\b\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/;
const SOCIAL_SECURITY_NUMBER = /\b\d{3}-\d{2}-\d{4}\b/;
const RESIDENT_NUMBER = /\b\d{6}-[1-8]\d{6}\b/;
const KEY_BLOCK = /-----BEGIN [A-Z ]*-----/;
const SHAPES = [CREDENTIAL, SIGNED_TOKEN, CARD_NUMBER, SOCIAL_SECURITY_NUMBER];

/**
 * Long runs that mix upper case, lower case and several digits look like generated secrets, not words.
 * Runs split at path, dot and hyphen separators so file paths, model names and kebab-case identifiers
 * are judged segment by segment.
 */
const MIXED_MIN_LENGTH = 24;
const MIXED_MIN_DIGITS = 3;
const isMixedRun = ([run]: RegExpExecArray): boolean =>
  run.length >= MIXED_MIN_LENGTH &&
  /[a-z]/.test(run) &&
  /[A-Z]/.test(run) &&
  (run.match(/[0-9]/g)?.length ?? 0) >= MIXED_MIN_DIGITS;

const namesSecret = (text: string): boolean => VOCABULARY.some((word) => word.test(text));
const isShapedLikeSecret = (text: string): boolean =>
  SHAPES.some((shape) => shape.test(text)) ||
  [...text.matchAll(/[A-Za-z0-9+_=]+/g)].some(isMixedRun);

/** Longer than any plain word and shorter than every value recognised by its shape. */
const WORD_MAX_LENGTH = 16;
/** A word, or the phrase "private key", with a `:` or `=` and the first character of a value after it. */
const WORD_AND_VALUE = /(private key|[\p{L}\p{M}_-]+)(\s*[:=]\s*\S)?/giu;
/**
 * The parts of a name joined by hyphens, such as `token-refusal-test`. An identifier joined by
 * underscores, such as the name of a credential variable, stays one part and keeps its vocabulary.
 */
const COMPOUND_PART = /[^-]+/gu;

const isVocabulary = (word: string): boolean => word.length < WORD_MAX_LENGTH && namesSecret(word);

/**
 * A set-aside part, letter for letter in the same case, so the shape check still reads the compound it
 * belongs to (a credential prefix with its body) while the vocabulary is gone. A letter outside ASCII is
 * in no shape, so a space stands for it.
 */
function blankedOut(part: string): string {
  return part.replace(/[^_]/gu, (letter) =>
    /[a-z]/u.test(letter) ? 'x' : /[A-Z]/u.test(letter) ? 'X' : ' ',
  );
}

/**
 * A word that only names a secret is set aside before the text is looked at, which still finds credential
 * prefixes, key blocks, tokens and card or identity numbers by their shape. A name too long for that is
 * set aside part by part. A set-aside word followed by `:` or `=` and a value is a secret written out.
 *
 * Accepted residual risk: a short, low-entropy value written as plain prose ("my password is hunter2")
 * has no shape to recognise. The realistic accidental pastes (keys, tokens, card and identity numbers) do.
 */
export function carriesSecretValue(text: string): boolean {
  let assigned = false;
  const rest = text.replace(WORD_AND_VALUE, (match, word: string, value: string | undefined) => {
    const kept = isVocabulary(word)
      ? ' '
      : word.length < WORD_MAX_LENGTH
        ? word
        : word.replace(COMPOUND_PART, (part) => (isVocabulary(part) ? blankedOut(part) : part));
    if (kept === word) return match;
    if (value !== undefined) assigned = true;
    return kept;
  });
  return (
    assigned ||
    KEY_BLOCK.test(text) ||
    RESIDENT_NUMBER.test(text) ||
    namesSecret(rest) ||
    isShapedLikeSecret(rest)
  );
}
