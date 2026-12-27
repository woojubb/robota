/** An emoji, with the selector or the skin tone that belongs to it. */
const PICTURE = String.raw`(?=\p{Emoji})\p{Extended_Pictographic}(?:[\ufe0e\ufe0f]|\p{Emoji_Modifier})?`;
/** A letter of the Arabic script, which Persian and Urdu are written in too. */
const ARABIC_LETTER = String.raw`(?=\p{L})\p{Script=Arabic}`;
/** A mark on a letter, without those that show as nothing, the variation selectors among them. */
const SEEN_MARK = String.raw`(?:(?!\p{Default_Ignorable_Code_Point})\p{Mn})`;

/**
 * Where a character that has no shape of its own can be seen by what it does to the ones beside it.
 * The fourth line begins with viramas, the signs that suppress a vowel in the scripts of India and Sri Lanka.
 * They are listed by hand, since JavaScript has no property for them. What this misses is written out.
 */
const SHAPES_WHAT_IS_BESIDE_IT = new RegExp(
  `(${[
    String.raw`${PICTURE}(?:\u200d${PICTURE})*`,
    String.raw`[0-9#*]\ufe0f\u20e3`,
    String.raw`${ARABIC_LETTER}${SEEN_MARK}*\u200c(?=${ARABIC_LETTER})`,
    String.raw`[\u094d\u09cd\u0a4d\u0acd\u0b4d\u0bcd\u0c4d\u0ccd\u0d4d\u0dca][\u200c\u200d]`,
    String.raw`\u09b0\u200d(?=\u09cd)|\u0cb0\u200d(?=\u0ccd)`,
  ].join('|')})`,
  'u',
);

/** Unicode counts the empty Braille pattern, the last of these, as a symbol and not as a space. */
const HIDES_OR_MOVES =
  /<(?=U\+)|[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/**
 * `name` with what a display obeys or does not show written out, as in `<U+009D>`: control characters,
 * format characters, among them those that change the direction of text, line separators, half of a
 * surrogate pair, what Unicode has a display ignore by default, and the empty Braille pattern.
 *
 * The exception is a joiner, a non-joiner or a variation selector in one of the places listed here for
 * it. A joiner and a selector stay in an emoji, a non-joiner between Arabic letters, a joiner or a
 * non-joiner after a virama, and a joiner between a Bengali or Kannada ra and its virama. Anywhere else
 * they are written out, in a few ordinary names too, such as one with a joiner in Khmer. So are the hidden
 * tags that spell the flag of England. The other letters and marks, and every space that has a width, stay.
 *
 * The place is all that is looked at. One that stays can still show as nothing: a non-joiner after an
 * Arabic letter that never joins the next, a joiner after a virama among Latin letters, or any of them
 * where the display does not shape the script. Letters of a script that is written from right to left
 * order the line, with the digits and signs between them, as they do anywhere. Nor do two different names
 * always look different: a no-break space looks like a plain one, a Cyrillic letter like a Latin one.
 *
 * The `<` of a `<U+` that the name itself holds is written out too, so each `<U+` in the result begins a
 * written-out character. For a name in a question or a refusal: nothing of it is removed, it breaks no
 * line, and it takes nothing of the sentence around it away.
 */
export function nameForDisplay(name: string): string {
  // Two steps and not one expression with lookarounds: a release of Bun matched such a one wrongly and let
  // a hidden character pass. Here a place that the first step misses is written out. The odd parts are
  // the places it found.
  return name
    .split(SHAPES_WHAT_IS_BESIDE_IT)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(HIDES_OR_MOVES, spelledOut)))
    .join('');
}

function spelledOut(character: string): string {
  return `<U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}>`;
}
