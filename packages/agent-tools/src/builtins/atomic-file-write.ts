import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

import { canonicalizePath } from '@robota-sdk/agent-core/node';
import { createStableRootedFileWriter } from '@robota-sdk/agent-os/file-authority';

/**
 * The way from the root to the file, as it was written. A path may name the root another way than
 * the root names itself (through a link, or on Windows by an 8.3 short name): the root is then the
 * topmost directory of the path that is the same place. What follows it is not resolved here, so a
 * link below the root, one back to the root included, still reaches the authority, which follows none.
 */
function rootRelativeSegments(rootDirectory: string, filePath: string): readonly string[] {
  const root = resolve(rootDirectory);
  const target = resolve(filePath);
  const path = relative(root, target);
  if (path.length === 0) return [];
  const asWritten = path.split(sep);
  if (asWritten[0] !== '..' && !isAbsolute(path)) return asWritten;
  const place = canonicalizePath(root);
  const below: string[] = [];
  let found: readonly string[] | undefined;
  for (let current = target; ; current = dirname(current)) {
    if (canonicalizePath(current) === place) found = [...below];
    if (current === dirname(current)) break;
    below.unshift(basename(current));
  }
  if (found === undefined) throw new Error(`"${filePath}" is not below "${rootDirectory}"`);
  return found;
}

/**
 * Atomically replace one UTF-8 file through a retained root authority. The authority performs every
 * directory walk and commit relative to native handles, so a path checked by the caller cannot be
 * retargeted to a different parent before the write lands.
 */
export async function atomicWriteUtf8File(
  filePath: string,
  content: string,
  rootDirectory = dirname(filePath),
): Promise<void> {
  const writer = createStableRootedFileWriter(rootDirectory);
  try {
    writer.writeUtf8(rootRelativeSegments(rootDirectory, filePath), content);
  } finally {
    writer.close();
  }
}
