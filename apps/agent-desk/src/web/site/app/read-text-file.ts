import { LIMITS } from '../../../shared/contract';
import { lengthOf } from '../../ui/kit';

export type TFileProblem = 'type' | 'empty' | 'long';

/** Four bytes is the most one character takes, so anything larger cannot fit and is not read. */
const MAX_BYTES = LIMITS.knowledgeChars * 4;

/** Older editors on Korean Windows save text in their own encoding, which is never valid UTF-8. */
function decode(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('euc-kr').decode(bytes);
  }
}

/** A .txt or .md file as an entry named after it. */
export async function readTextFile(
  file: File,
): Promise<{ title: string; text: string } | { problem: TFileProblem }> {
  const [, stem = '', extension = ''] = /^(.*?)(\.[^.]*)?$/su.exec(file.name) ?? [];
  if (!['.txt', '.md'].includes(extension.toLowerCase())) return { problem: 'type' };
  if (file.size > MAX_BYTES) return { problem: 'long' };
  const text = decode(await file.arrayBuffer()).trim();
  // A NUL means a renamed document or picture, not text.
  if (text.includes('\0')) return { problem: 'type' };
  if (!text) return { problem: 'empty' };
  if (lengthOf(text) > LIMITS.knowledgeChars) return { problem: 'long' };
  const title = stem.normalize('NFC').replace(/[_-]+/gu, ' ').trim();
  return { title: [...title].slice(0, LIMITS.knowledgeTitleChars).join(''), text };
}
