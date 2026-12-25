import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { canonicalRealPath } from '../workspace-trust/canonical-real-path.js';

const CONFIG = `[user]
	name = Test
	email = test@example.com
[init]
	defaultBranch = main
	templateDir =
[gc]
	auto = 0
[maintenance]
	auto = false
`;

/**
 * The environment of a test's git: what the machine configures does not reach it. It has an identity,
 * signs nothing, runs no hook the test did not write and starts no maintenance of its own. It finds
 * no repository in the temporary directory itself or above it, so a directory a test makes there is
 * outside every repository until the test makes one.
 *
 * `home` is an empty directory the test made and removes. A git variable this process inherited is
 * in the result as undefined: a child started with the result does not get it, and `vi.stubEnv` of
 * every entry takes it out of this process, for a git that runs with this process's environment.
 */
export function hermeticGitEnv(home: string): NodeJS.ProcessEnv {
  const config = join(home, 'gitconfig');
  writeFileSync(config, CONFIG);
  const inherited = Object.keys(process.env).filter((name) => /^GIT_/i.test(name));
  return {
    ...Object.fromEntries(inherited.map((name) => [name, undefined])),
    PATH: process.env.PATH,
    HOME: home,
    // git reads its ignore and attributes files from here, whatever GIT_CONFIG_GLOBAL says.
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: config,
    GIT_CEILING_DIRECTORIES: canonicalRealPath(tmpdir()),
  };
}
