/**
 * The tokens a text takes, estimated before a model counts them: four ASCII characters to a token, and
 * one token for every other character, which a tokenizer rarely packs together.
 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) < 128) ascii += 1;
  return Math.ceil(ascii / 4) + text.length - ascii;
}
