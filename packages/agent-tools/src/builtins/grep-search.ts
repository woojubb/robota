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

/** Expand the first `{a,b}` group (recursively), so every alternative is a brace-free glob. */
function expandBraces(glob: string): string[] {
  const open = glob.indexOf('{');
  if (open === -1) return [glob];
  let depth = 0;
  let close = -1;
  for (let i = open; i < glob.length && close === -1; i++) {
    if (glob[i] === '{') depth++;
    else if (glob[i] === '}' && --depth === 0) close = i;
  }
  if (close === -1) return [glob];
  const prefix = glob.slice(0, open);
  const suffix = glob.slice(close + 1);
  const options: string[] = [];
  let itemDepth = 0;
  let start = open + 1;
  for (let i = open + 1; i < close; i++) {
    if (glob[i] === '{') itemDepth++;
    else if (glob[i] === '}') itemDepth--;
    else if (glob[i] === ',' && itemDepth === 0) {
      options.push(glob.slice(start, i));
      start = i + 1;
    }
  }
  options.push(glob.slice(start, close));
  return options.flatMap((option) => expandBraces(prefix + option + suffix));
}

/**
 * Convert one brace-free glob to a RegExp. `**` followed by `/` matches zero or more folders,
 * other `**` any text, and `*` any text within one path segment.
 */
function globToRegex(glob: string): RegExp {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith('**/', i)) {
      source += '(?:.*/)?';
      i += 2;
    } else if (glob.startsWith('**', i)) {
      source += '.*';
      i += 1;
    } else if (glob[i] === '*') {
      source += '[^/]*';
    } else {
      source += glob[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

/**
 * Check whether a file matches an optional glob filter.
 *
 * `relativePath` is the file's `/`-separated path below the searched folder. A glob without `/`
 * is compared with the file name alone, so `*.ts` selects that name in any folder; a glob with
 * `/` is compared with the whole relative path. A leading `!` selects the files the rest does not.
 */
function matchesGlob(relativePath: string, glob: string | undefined): boolean {
  if (glob === undefined) return true;
  const negated = glob.startsWith('!');
  const alternatives = expandBraces(negated ? glob.slice(1) : glob).map((alternative) => {
    const subject = alternative.includes('/')
      ? relativePath
      : relativePath.slice(relativePath.lastIndexOf('/') + 1);
    return globToRegex(alternative).test(subject);
  });
  const matched = alternatives.some(Boolean);
  return negated ? !matched : matched;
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
        if (matchesGlob(relative(dirPath, fullPath).split(sep).join('/'), glob)) {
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
