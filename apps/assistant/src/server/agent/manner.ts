/** What a model does not keep to in the way it addresses a person and ends an answer, put right by the app. */
import { words } from '../messages/agent';
import { holds, normal, SENTENCE_END } from './sentences';

const { honorific, titles, calls } = words.ko.manner;
const CLOSINGS = Object.values(words).flatMap(({ manner }) => manner.closings);

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/** The name alone, whether or not the person gave it with the word of respect. */
const bare = (name: string): string =>
  name.endsWith(honorific) ? name.slice(0, -honorific.length).trim() : name.trim();

/** After a name the Korean word of respect stands apart; after a title it is one word with it. */
export function withNameApart(text: string, name: string | undefined): string {
  const own = bare(name ?? '');
  if (own === '' || titles.some((title) => own.endsWith(title))) return text;
  const glued = new RegExp(`(?<![\\p{L}\\p{N}])${escaped(own)}${honorific}`, 'gu');
  return text.replace(glued, () => `${own} ${honorific}`);
}

/** Without the name an answer begins with, as a letter would. */
function withoutAddress(text: string, name: string | undefined): string {
  const own = bare(name ?? '');
  if (own === '') return text;
  const called = new RegExp(`^${escaped(own)}(?:\\s?(?:${calls.join('|')}))?\\s*,\\s*`, 'u');
  const rest = text.replace(called, '');
  if (rest === '' || rest === text) return text;
  return rest.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
}

/** Without a last sentence that only offers to be there; when it is all there is, it is the answer. */
function withoutClosing(text: string): string {
  const breaks = [...text.matchAll(new RegExp(SENTENCE_END, 'gu'))];
  const at = breaks.at(-1)?.index;
  if (at === undefined) return text;
  const last = normal(text.slice(at));
  return CLOSINGS.some((closing) => holds(last, closing)) ? text.slice(0, at).trimEnd() : text;
}

export const wellMannered = (text: string, name: string | undefined): string =>
  withoutClosing(withoutAddress(text, name));
