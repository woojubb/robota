import { realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import type { IAskedTrust } from './sidecar.js';

/** A native decision for a Git worktree root may cover a folder selected inside it. */
export function selectedFolderWithinTrustRoot(folder: string, root: string): boolean {
  try {
    const remainder = relative(realpathSync(root), realpathSync(folder));
    return remainder === '' ||
      (remainder !== '..' && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder));
  } catch { return false; }
}

/** Ask for the approval the person gave: it names the exact path, not the text the question showed. */
export function approveAskedTrust(
  asked: IAskedTrust,
  candidate: string,
  approve: (workspace: string, candidate: string) => Promise<boolean>,
): Promise<boolean> {
  return approve(asked.workspace, candidate);
}
