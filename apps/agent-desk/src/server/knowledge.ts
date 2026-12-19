/**
 * What an agent knows: entries split into passages, and a search over them that runs in memory for each
 * question. Words of spaced scripts match as words; Hangul, Han and Kana match as character pairs, so a
 * noun still matches with a particle attached. Rare terms weigh more, and a title match counts extra.
 * No stored index: an agent's knowledge is small and the search is the same every time.
 */

export const PASSAGE_CHARS = 700;
/** Passages one search may return, as long as they fit. */
export const MAX_HITS = 15;
/**
 * What one search may return, and the size of knowledge that is read whole. About 3,000 tokens in English
 * and up to 8,000 in Korean, carried by the model calls that follow in the same turn.
 */
export const MAX_RESULT_CHARS = 12_000;
/** Room kept for the line that says how many passages are left out. */
const MORE_LINE_CHARS = 40;
/** The least share of a question's weight a passage must carry to be a candidate. */
const FLOOR = 0.1;
/** How much of a question's words (those found nowhere included) a passage must hold to be shown when nothing tells passages apart. */
const COVERAGE = 0.5;
const TITLE_BOOST = 2;

export interface IEntry {
  id: string;
  title: string;
  text: string;
}
export interface IPassage {
  entryId: string;
  title: string;
  text: string;
}
export interface ISearchHit {
  title: string;
  text: string;
  score: number;
}
export interface ISearchResult {
  hits: ISearchHit[];
  /** What the agent reads. */
  text: string;
  /** The knowledge is small enough that the agent read every entry, whatever the words matched. */
  all: boolean;
}

const SENTENCE_END = /(?<=[.!?\u3002\uFF01\uFF1F\u2026])\s+|(?<=[\u3002\uFF01\uFF1F])/u;

/** Passages of about `PASSAGE_CHARS`, cut at paragraph or sentence ends where there is one. */
export function splitPassages(text: string, target = PASSAGE_CHARS): string[] {
  const pieces: string[] = [];
  for (const paragraph of text.split(/\n+/u)) {
    const trimmed = paragraph.trim();
    if (trimmed === '') continue;
    if (trimmed.length <= target) {
      pieces.push(trimmed);
      continue;
    }
    for (const sentence of trimmed.split(SENTENCE_END)) {
      let rest = sentence.trim();
      while (rest.length > target) {
        const space = rest.lastIndexOf(' ', target);
        const at = space > target / 2 ? space : target;
        pieces.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }
      if (rest !== '') pieces.push(rest);
    }
  }
  const passages: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (current !== '' && current.length + 1 + piece.length > target) {
      passages.push(current);
      current = piece;
    } else {
      current = current === '' ? piece : `${current}\n${piece}`;
    }
  }
  if (current !== '') passages.push(current);
  return passages;
}

const CJK = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const RUN =
  /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[\p{L}\p{N}]+/gu;
const STOP_WORDS = new Set(
  'a an the and or of to in on at for is are was were be do does did i you he she it we they me my your what which who how when where why can could would should will with about this that these those there any some not no if as by from'.split(
    ' ',
  ),
);

function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('es') && /(?:s|x|z|ch|sh)es$/u.test(word))
    return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** The terms of a text: stems of words, and pairs of characters (one character alone) of CJK runs. */
export function terms(value: string): string[] {
  const out: string[] = [];
  for (const [run] of value.normalize('NFKC').toLowerCase().matchAll(RUN)) {
    if (CJK.test(run)) {
      const chars = [...run];
      if (chars.length === 1) out.push(chars[0] ?? '');
      for (let index = 0; index + 1 < chars.length; index += 1)
        out.push(`${chars[index]}${chars[index + 1]}`);
    } else if (!STOP_WORDS.has(run)) {
      out.push(stem(run));
    }
  }
  return out;
}

interface IIndexed extends IPassage {
  terms: Set<string>;
  titleTerms: Set<string>;
}

export function search(entries: readonly IEntry[], query: string): ISearchResult {
  const passages: IIndexed[] = [];
  for (const entry of entries) {
    const titleTerms = new Set(terms(entry.title));
    for (const text of splitPassages(entry.text))
      passages.push({
        entryId: entry.id,
        title: entry.title,
        text,
        terms: new Set([...terms(text), ...titleTerms]),
        titleTerms,
      });
  }
  if (passages.length === 0) return none();
  const wanted = [...new Set(terms(query))];
  const frequency = (term: string) =>
    passages.reduce((count, passage) => count + (passage.terms.has(term) ? 1 : 0), 0);
  const weight = (term: string) => {
    const df = frequency(term);
    return df === 0 ? 0 : Math.log(1 + passages.length / df);
  };
  // A term in most of the passages (a common ending, a common word) does not say which one answers.
  const strong = new Set(
    wanted.filter((term) => {
      const df = frequency(term);
      return df > 0 && df <= Math.max(1, passages.length / 2);
    }),
  );
  // A term found nowhere in this knowledge says nothing about which passage answers.
  const weights = new Map(
    wanted.map((term) => [term, weight(term)] as const).filter(([, w]) => w > 0),
  );
  const total = [...weights.values()].reduce((sum, value) => sum + value, 0);
  const scored = passages.map((passage, order) => {
    let score = 0;
    let matched = 0;
    let discriminating = false;
    for (const [term, value] of weights) {
      if (!passage.terms.has(term)) continue;
      if (strong.has(term)) discriminating = true;
      matched += value;
      score += value * (passage.titleTerms.has(term) ? TITLE_BOOST : 1);
    }
    return { passage, order, score, discriminating, share: total === 0 ? 0 : matched / total };
  });
  const ranked = [...scored].sort((a, b) => b.score - a.score || a.order - b.order);
  const block = (passage: IPassage) => `[${passage.title}]\n${passage.text}`;
  const everything = passages.reduce((sum, passage) => sum + block(passage).length + 2, 0);
  const matches = ranked.filter(
    (candidate) => candidate.discriminating && candidate.share >= FLOOR,
  );
  // When no word tells passages apart (the agent's own name, the one subject of a page), the best of
  // them are still the answer: nothing found would be a worse one.
  const unseen = wanted.length - weights.size;
  const heaviest = Math.max(0, ...weights.values());
  const covered = (candidate: (typeof ranked)[number]) =>
    candidate.score > 0 &&
    candidate.share >= FLOOR &&
    (total === 0 ? false : (candidate.share * total) / (total + unseen * heaviest) >= COVERAGE);
  const loose = ranked.filter((candidate) => candidate.score > 0 && candidate.share >= FLOOR);
  const best = matches.length > 0 ? matches : ranked.filter(covered);
  const toHit = (candidate: (typeof ranked)[number]): ISearchHit => ({
    title: candidate.passage.title,
    text: candidate.passage.text,
    score: candidate.score,
  });

  if (everything <= MAX_RESULT_CHARS) {
    // All of it fits, and a miss costs more than an extra passage: the agent reads everything.
    const text = ranked.map((candidate) => block(candidate.passage)).join('\n\n');
    return {
      hits: best.map(toHit),
      text: best.length > 0 ? text : `${NO_WORD_MATCH}\n\n${text}`,
      all: true,
    };
  }
  const hits: ISearchHit[] = [];
  const blocks: string[] = [];
  let used = 0;
  const pool = matches.length > 0 ? matches : loose;
  for (const candidate of pool.slice(0, MAX_HITS)) {
    const text = block(candidate.passage);
    if (used + text.length > MAX_RESULT_CHARS - MORE_LINE_CHARS) break;
    used += text.length + 2;
    blocks.push(text);
    hits.push(toHit(candidate));
  }
  if (hits.length === 0) return none();
  // What is left out is said, so a few passages never read as all of them.
  const left = pool.length - hits.length;
  if (left > 0) blocks.push(`${left} more ${left === 1 ? 'passage matches' : 'passages match'}`);
  return { hits, text: blocks.join('\n\n'), all: false };
}

export const NO_WORD_MATCH =
  'Nothing matched these words, so this is all the knowledge there is. Read it for what answers the question.';

export const NOTHING_FOUND = 'Nothing in the knowledge matches this question.';

function none(): ISearchResult {
  return { hits: [], text: NOTHING_FOUND, all: false };
}
