import { NodeFileSystem } from '@robota-sdk/agent-framework/node';

const files = new NodeFileSystem();

/**
 * Where a directory is, in the spelling a workspace identity has. Trust, the daemon of a workspace
 * and a project's own sources are all found by comparing two answers to that question, so every
 * answer comes from here: on Windows Node's `realpathSync` keeps an 8.3 short name (`RUNNER~1`) as
 * it was typed, while git and the identity print the long one, and a trusted folder opened through
 * its short name would not be its own root. Throws when the path does not exist.
 */
export function canonicalDirectory(path: string): string {
  return files.realpathSync(path);
}
