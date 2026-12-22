/** Where a recovery phrase must never be found, and how to look for it. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Every file under `root`, recursively, with its contents. */
export function filesUnder(root: string): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push({ path, text: readFileSync(path, 'latin1') });
    }
  };
  walk(root);
  return out;
}

/**
 * The fragments that would give the phrase away: the phrase itself (spaced, joined, any case), every
 * run of three of its words, and each word as numbered on the screen it is shown on — so a partial,
 * reformatted or screen-copied phrase is caught as well as a whole one. Two words are no evidence:
 * the phrase is drawn at random from ordinary words, and a draw can hold a pair such as
 * "exact match" that the product's own text contains.
 */
export function phraseFragments(words: readonly string[], passphrase?: string): string[] {
  const fragments = [words.join(' '), words.join(''), words.join(',')];
  for (let i = 0; i + 2 < words.length; i += 1) fragments.push(words.slice(i, i + 3).join(' '));
  words.forEach((word, i) => fragments.push(`${i + 1}. ${word}`));
  if (passphrase !== undefined && passphrase.length > 0) fragments.push(passphrase);
  return fragments;
}

/** The fragments found in `text` (case-insensitive). Empty means nothing leaked. */
export function leakedIn(text: string, fragments: readonly string[]): string[] {
  return fragments.filter((fragment) => {
    const escaped = fragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(text);
  });
}
