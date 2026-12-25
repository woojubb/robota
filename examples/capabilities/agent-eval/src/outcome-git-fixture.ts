import { execFileSync } from 'node:child_process';

/** Makes `root` a repository with one commit of all its files, reading no git setup of the host. */
export function commitFixture(root: string): void {
  const inherited = Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'));
  const env = {
    ...Object.fromEntries(inherited),
    HOME: root,
    XDG_CONFIG_HOME: root,
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', root, ...args], { env, stdio: 'pipe' });
  };
  git('init', '--quiet');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@example.invalid');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'fixture');
}
