import { readFile } from 'node:fs/promises';

const read = (path: string) => readFile(new URL(path, import.meta.url), 'utf8');

/** The embed script with the button's words in every language: it runs where no message file can be loaded. */
export async function readEmbedScript(): Promise<string> {
  const [source, en, ko] = await Promise.all(
    ['./embed.js', '../messages/en.json', '../messages/ko.json'].map(read),
  );
  const words = (file: string | undefined) => (JSON.parse(file ?? '{}') as { embed: object }).embed;
  return (source ?? '').replace('__WORDS__', () =>
    JSON.stringify({ en: words(en), ko: words(ko) }),
  );
}
