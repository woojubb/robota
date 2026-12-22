/**
 * The `Grep` tool's search internals — file enumeration and per-file matching.
 *
 * Split out of `grep-tool.ts` by responsibility: this module is HOW the search is performed, while
 * `grep-tool.ts` is the tool SURFACE — schema, model-facing description, factory, and the result
 * envelope. Neither half needs to know the other's concerns.
 */

import { readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import { isWithinCwd } from './path-guard.js';

/** Most globs one with braces may stand for: each is asked for every file, on the caller's event loop. */
const MAX_GLOB_ALTERNATIVES = 256;

/**
 * The globs that the outermost `{a,b}` stands for; braces without a comma are part of a name. A group
 * inside an alternative is expanded with that one alone, so those of two alternatives add up.
 */
function expandGroup(glob: string): string[] | undefined {
  const open: number[][] = [];
  let outer: number[] = [];
  for (let i = 0; i < glob.length; i++) {
    if (glob[i] === '{') open.push([i]);
    else if (glob[i] === ',') open.at(-1)?.push(i);
    else if (glob[i] === '}') {
      const marks = open.pop();
      if (marks === undefined || marks.length === 1) continue;
      if (outer.length === 0 || marks[0]! < outer[0]!) outer = [...marks, i];
    }
  }
  if (outer.length === 0) return undefined;
  const [before, after] = [glob.slice(0, outer[0]), glob.slice(outer.at(-1)! + 1)];
  return outer.slice(1).map((end, k) => before + glob.slice(outer[k]! + 1, end) + after);
}

function expandBraces(glob: string): string[] {
  const expanded: string[] = [];
  const pending = [glob];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const group = expandGroup(next);
    if (group === undefined) expanded.push(next);
    else pending.push(...group);
    if (expanded.length + pending.length > MAX_GLOB_ALTERNATIVES) {
      throw new Error(
        `The glob stands for more than ${MAX_GLOB_ALTERNATIVES} globs; use fewer braces.`,
      );
    }
  }
  return expanded;
}

/**
 * One glob without braces. `**` followed by `/` stands for any number of folders, none included, any
 * other `**` for any text, `*` for text within one name and `?` for one character of it.
 */
function globToRegex(glob: string): RegExp {
  const source = glob.replace(/(?:\*\*\/)+|\*\*|[*?.+^${}()|[\]\\]/g, (part) => {
    if (part.startsWith('**')) return part.endsWith('/') ? '(?:.*/)?' : '.*';
    if (part === '*') return '[^/]*';
    return part === '?' ? '[^/]' : `\\${part}`;
  });
  return new RegExp(`^${source}$`, 's');
}

/**
 * Whether a file is one the glob selects, told by its `/`-separated path below the searched folder.
 * A glob without `/` is compared with the file name alone, so `*.ts` selects that name in any folder.
 * A leading `!` selects the files the rest does not.
 */
function globMatcher(glob: string): (path: string) => boolean {
  const negated = glob.startsWith('!');
  const globs = expandBraces(negated ? glob.slice(1) : glob).map((one) => ({
    regex: globToRegex(one),
    nameOnly: !one.includes('/'),
  }));
  return (path) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    return globs.some(({ regex, nameOnly }) => regex.test(nameOnly ? name : path)) !== negated;
  };
}

/**
 * Ceiling on how many directory entries `collectFiles` will `stat` before it stops walking.
 *
 * Without a cap, enumeration and stat fan-out scale with the whole tree under the search root,
 * not with any result limit — a directory with millions of files makes every `Grep` call walk and
 * stat millions of entries before `headLimit` ever gets a chance to truncate the OUTPUT. This bounds
 * the WALK itself.
 */
export const DEFAULT_MAX_COLLECTED_FILES = 50_000;

export interface ICollectFilesResult {
  files: string[];
  /** True when the walk stopped at `maxFiles` with more of the tree left unvisited. */
  truncated: boolean;
}

/**
 * Gather files under a directory recursively, excluding node_modules/.git, stopping once `maxFiles`
 * entries have been visited.
 *
 * `containmentRoot` drops any entry whose CANONICAL path escapes the root, before it is
 * descended into or read. `stat` follows symlinks, so without this a link inside the root pointing
 * out of it made the whole target tree readable — including, for a symlinked FILE, its contents.
 */
export async function collectFiles(
  dirPath: string,
  glob: string | undefined,
  containmentRoot: string | undefined,
  maxFiles: number = DEFAULT_MAX_COLLECTED_FILES,
): Promise<ICollectFilesResult> {
  const selects = glob === undefined ? undefined : globMatcher(glob);
  const results: string[] = [];
  let visited = 0;
  let truncated = false;

  async function walk(current: string): Promise<void> {
    if (truncated) return;
    let entryNames: string[];
    try {
      entryNames = await readdir(current);
    } catch {
      return;
    }

    for (const name of entryNames) {
      if (truncated) return;
      if (name === 'node_modules' || name === '.git') continue;

      const fullPath = join(current, name);
      if (!isWithinCwd(fullPath, containmentRoot)) continue;

      if (visited >= maxFiles) {
        truncated = true;
        return;
      }
      visited++;

      let fileStat: Awaited<ReturnType<typeof stat>>;
      try {
        fileStat = await stat(fullPath);
      } catch {
        continue;
      }

      if (fileStat.isDirectory()) {
        await walk(fullPath);
      } else if (fileStat.isFile()) {
        if (selects === undefined || selects(relative(dirPath, fullPath).split(sep).join('/'))) {
          results.push(fullPath);
        }
      }
    }
  }

  await walk(dirPath);
  return { files: results, truncated };
}

/** Search a single file for lines matching the regex. */
export function searchFile(
  content: string,
  filePath: string,
  regex: RegExp,
  contextLines: number,
  outputMode: 'files_with_matches' | 'content' | 'count',
  maxOutputBytes?: number,
): string[] {
  const lines = content.split('\n');
  const matchingIndices: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (regex.test(lines[i])) {
      matchingIndices.push(i);
    }
  }

  if (matchingIndices.length === 0) return [];

  if (outputMode === 'files_with_matches') {
    return [filePath];
  }

  if (outputMode === 'count') {
    return [`${filePath}:${matchingIndices.length}`];
  }

  // content mode — include context lines
  const includedIndices = new Set<number>();
  for (const idx of matchingIndices) {
    for (
      let c = Math.max(0, idx - contextLines);
      c <= Math.min(lines.length - 1, idx + contextLines);
      c++
    ) {
      includedIndices.add(c);
    }
  }

  const outputLines: string[] = [];
  let outputBytes = 0;
  const sortedIndices = Array.from(includedIndices).sort((a, b) => a - b);

  let prevIdx: number | undefined;
  let matchingCursor = 0;
  for (const idx of sortedIndices) {
    if (prevIdx !== undefined && idx > prevIdx + 1) {
      outputLines.push('--');
    }
    const lineNum = idx + 1;
    while (matchingIndices[matchingCursor] < idx) matchingCursor++;
    const marker = matchingIndices[matchingCursor] === idx ? ':' : '-';
    const row = `${filePath}:${lineNum}${marker}${lines[idx]}`;
    outputBytes += Buffer.byteLength(row, 'utf8') + 1;
    if (maxOutputBytes !== undefined && outputBytes > maxOutputBytes) throw new Error('byte limit');
    outputLines.push(row);
    prevIdx = idx;
  }

  return outputLines;
}
