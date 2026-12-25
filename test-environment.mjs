/**
 * The environment every test runs in. Loading this module takes the launching shell's settings and the
 * machine's home out of the process, and so out of everything it starts: no single test file could, and
 * none wants them. Vitest loads it through `vitest.shared.ts`, jest through its configuration and
 * `node --test` through `--import`.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Git exports `GIT_DIR` and its like into whatever it starts, and they outrank the working directory: a
 * test run from a hook built its fixture repositories in the repository being pushed, and rewrote the
 * shared branch three times. They are deleted, not emptied, because git reads an empty value.
 */
const { variables } = JSON.parse(
  readFileSync(new URL('./scripts/harness/git-ambient-env.json', import.meta.url), 'utf8'),
);
for (const name of variables) delete process.env[name];
// Git's other two sources on the machine, the system file and the XDG one; the home below is the third.
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.XDG_CONFIG_HOME;

/**
 * A vendor SDK reads its destination and credentials from the environment on its own, so a gateway URL in
 * the shell moves a provider under test; and CI exports a whole fixture product, with one state directory
 * for every file of a job, where a local run has none. A test that needs either sets its own.
 */
const AMBIENT_SETTINGS =
  /^(?:ANTHROPIC|OPENAI|AZURE_OPENAI|GOOGLE|GEMINI|ROBOTA|PRODUCT|PROJECT|SERVICE|SECURITY|DEPLOY)_/iu;
for (const name of Object.keys(process.env))
  if (AMBIENT_SETTINGS.test(name)) delete process.env[name];

// Corepack keeps the package manager in the home, by this rule: without it, a test that starts `pnpm`
// would fetch it from the network again in every run.
process.env.COREPACK_HOME ??= join(
  process.env.XDG_CACHE_HOME ?? process.env.LOCALAPPDATA ?? join(homedir(), '.cache'),
  'node/corepack',
);

/**
 * Several entry points default to the user's home, so a test that names none would read the settings,
 * skills and hooks of whoever runs it, and pass or fail with them. The home is an existing, empty
 * directory, because a missing one makes such a read a no-op instead of an empty read; it is assigned,
 * because without `HOME` Node asks the password database and finds the real one; and it is published, so
 * that a test can name the home it should have been given. Temporary files, installed programs and
 * their sign-ins stay the machine's.
 */
const home = mkdtempSync(join(tmpdir(), 'robota-test-home-'));
// Every file of the run may share it, so what one test wrote here another would read: a write fails at
// once instead, and a test that needs a writable home makes its own. Windows holds no directory to its mode.
if (process.platform !== 'win32') chmodSync(home, 0o555);
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.AGENT_TEST_HOME = home;
// The processes that use it have ended by now; `force` keeps a failed run from failing a second time.
process.on('exit', () => rmSync(home, { recursive: true, force: true }));
