/**
 * A fair guess of what a text costs a model, in tokens: four characters of ASCII to a token and every
 * other character on its own, which is near what the platform estimates for text in any script.
 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) < 128) ascii += 1;
  return Math.ceil(ascii / 4) + text.length - ascii;
}
