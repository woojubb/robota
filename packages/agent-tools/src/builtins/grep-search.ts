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

/** What each `{`, `,` and `}` of a group with alternatives becomes; any other brace is itself. */
function alternatives(glob: string): Map<number, string> {
  const roles = new Map<number, string>();
  const open: { at: number; commas: number[] }[] = [];
  for (let i = 0; i < glob.length; i++) {
    if (glob[i] === '{') open.push({ at: i, commas: [] });
    else if (glob[i] === ',') open.at(-1)?.commas.push(i);
    else if (glob[i] === '}') {
      const group = open.pop();
      if (group === undefined || group.commas.length === 0) continue;
      roles.set(group.at, '(?:').set(i, ')');
      for (const comma of group.commas) roles.set(comma, '|');
    }
  }
  return roles;
}

/**
 * Whether a file is one the glob selects, told by its `/`-separated path below the searched folder.
 * A glob without `/` is about the file name alone, in any folder. `**` followed by `/` stands for any
 * number of folders, none included, any other `**` for any text, `*` for text within one name and `?`
 * for one character of it.
 *
 * One regular expression for the whole search: the walk asks it for every file, on the caller's
 * event loop.
 */
function globMatcher(glob: string): (path: string) => boolean {
  const negated = glob.startsWith('!');
  const pattern = negated ? glob.slice(1) : glob;
  const roles = alternatives(pattern);
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const folders = /^(?:\*\*\/)+/.exec(pattern.slice(i))?.[0];
    if (folders !== undefined) {
      source += '(?:.*/)?';
      i += folders.length - 1;
    } else if (pattern.startsWith('**', i)) {
      source += '.*';
      i += 1;
    } else if (pattern[i] === '*') {
      source += '[^/]*';
    } else if (pattern[i] === '?') {
      source += '[^/]';
    } else if (pattern[i] === '/' && roles.get(i - 1) === ')') {
      // A group can end in `**`, which stands for no folder as well.
      source += '(?:/|(?<=/|^))';
    } else {
      source += roles.get(i) ?? pattern[i]!.replace(/[.+^${}()|[\]\\]/, '\\$&');
    }
  }
  const regex = new RegExp(`^${source}$`, 's');
  const nameOnly = !pattern.includes('/');
  return (path) => regex.test(nameOnly ? path.slice(path.lastIndexOf('/') + 1) : path) !== negated;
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
