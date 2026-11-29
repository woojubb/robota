/**
 * The secret check for text a person or the agent writes in plain words: an attention policy, a case,
 * the reason and basis of a task offer, which a host that keeps such text may use too. Such text is
 * written in the vocabulary of secrets ("password", "token", "key": a sign-in notice is the usual
 * example), so it is judged by the value it carries, not by those words.
 */
import { containsSensitiveMemoryContent } from '@robota-sdk/agent-framework';

/**
 * Longer than any plain word and shorter than every value the secret check recognises by its shape (a
 * credential prefix with its body, a key block, a long mixed run), so a word this short that the check
 * flags is flagged by its vocabulary alone.
 */
const VOCABULARY_MAX_LENGTH = 16;
/** A word, or the phrase "private key", with a `:` or `=` and the first character of a value after it. */
const WORD_AND_VALUE = /(private key|[\p{L}\p{M}_-]+)(\s*[:=]\s*\S)?/giu;
/**
 * The parts of a name joined by hyphens, such as `token-refusal-test`. An identifier joined by
 * underscores, such as the name of a credential variable, stays one part and keeps its vocabulary.
 */
const COMPOUND_PART = /[^-]+/gu;
/** Shapes the secret check knows only through the words that usually precede them. */
const KEY_BLOCK = /-----BEGIN [A-Z ]*-----/u;
const NATIONAL_ID_NUMBER = /\b\d{6}-[1-8]\d{6}\b/u;

/** Whether the shared check flags this word by its vocabulary alone, being too short for any shape it knows. */
function vocabularyWord(word: string): boolean {
  return word.length < VOCABULARY_MAX_LENGTH && containsSensitiveMemoryContent(word);
}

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
 * Whether a text carries a secret value. A word the shared secret check flags by its vocabulary alone,
 * in any language it knows, is set aside before the check looks at what remains, which still refuses
 * credential prefixes, key blocks, tokens and card or identity numbers by their shape. A name too long
 * for that is set aside part by part, each part blanked out so the shape check still reads the whole
 * compound. A set-aside word followed by `:` or `=` and a value is a secret written out, so that is
 * refused as well.
 *
 * Accepted residual risk: a short, low-entropy value written as plain prose ("my password is hunter2")
 * has no shape to recognise and is not refused. The realistic accidental pastes (keys, tokens, card and
 * identity numbers) are.
 */
export function carriesSecretValue(text: string): boolean {
  let assigned = false;
  const rest = text.replace(WORD_AND_VALUE, (match, word: string, value: string | undefined) => {
    const kept = vocabularyWord(word)
      ? ' '
      : word.length < VOCABULARY_MAX_LENGTH
        ? word
        : word.replace(COMPOUND_PART, (part) => (vocabularyWord(part) ? blankedOut(part) : part));
    if (kept === word) return match;
    if (value !== undefined) assigned = true;
    return kept;
  });
  return (
    assigned ||
    KEY_BLOCK.test(text) ||
    NATIONAL_ID_NUMBER.test(text) ||
    containsSensitiveMemoryContent(rest)
  );
}
