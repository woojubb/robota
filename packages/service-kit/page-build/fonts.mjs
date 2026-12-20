// A typeface in the slices a site uses. One for Korean comes in about a hundred slices for each weight, and a
// style sheet that names all of them would be most of what a first visit loads.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** Printable ASCII, for addresses and digits; the rest comes from the words. */
const ASCII = Array.from({ length: 95 }, (_, index) => index + 32);

const folderOf = (app, from) =>
  dirname(createRequire(join(app, 'package.json')).resolve(`${from}/package.json`));

/** A style sheet beside the files it names. */
export const fontSheet = (app, from) => join(folderOf(app, from), 'site-fonts.css');

/** The faces whose `unicode-range` holds one of the characters, as `woff2` only. */
export function facesFor(sheet, text) {
  const used = new Set([...ASCII, ...[...text].map((character) => character.codePointAt(0) ?? 0)]);
  const covers = (range) => {
    const [from = 0, to = from] = range
      .trim()
      .slice(2)
      .split('-')
      .map((code) => parseInt(code, 16));
    return [...used].some((code) => code >= from && code <= to);
  };
  return [...sheet.matchAll(/@font-face \{[^}]+\}/gu)]
    .map(([face]) => face)
    .filter((face) => /unicode-range: ([^;]+);/u.exec(face)?.[1]?.split(',').some(covers))
    .map((face) => face.replace(/, url\([^)]+\.woff\) format\('woff'\)/u, ''))
    .join('\n');
}

export async function siteFonts(app, { from, weights, words }) {
  const read = (path) => readFile(path, 'utf8');
  const [text, sheets] = await Promise.all([
    Promise.all(words.map((file) => read(join(app, file)))),
    Promise.all(weights.map((weight) => read(join(folderOf(app, from), `${weight}.css`)))),
  ]);
  return sheets.map((sheet) => facesFor(sheet, text.join(''))).join('\n');
}
