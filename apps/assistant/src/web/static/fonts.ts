/**
 * The typeface in the slices these pages use. It comes in about a hundred slices for each weight, and a
 * style sheet that names all of them would be most of what a first visit loads.
 */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const WEIGHTS = [400, 500, 600];
const folder = () =>
  dirname(createRequire(import.meta.url).resolve('@fontsource/ibm-plex-sans-kr/package.json'));

/** A style sheet beside the files it names. */
export const fontSheet = () => join(folder(), 'site-fonts.css');

/** Printable ASCII, for addresses and digits; the rest comes from the words. */
const ASCII = Array.from({ length: 95 }, (_, index) => index + 32);

/** The faces whose `unicode-range` holds one of the characters, as `woff2` only. */
export function facesFor(sheet: string, text: string): string {
  const used = new Set([...ASCII, ...[...text].map((character) => character.codePointAt(0) ?? 0)]);
  const covers = (range: string) => {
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

export async function siteFonts(text: string): Promise<string> {
  const sheets = await Promise.all(
    WEIGHTS.map((weight) => readFile(join(folder(), `${weight}.css`), 'utf8')),
  );
  return sheets.map((sheet) => facesFor(sheet, text)).join('\n');
}
