import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { defineConfig, mergeConfig } from 'vitest/config';

import { HANG_BOUND_MS } from './vitest.hang-bound';

/**
 * The resource ceiling every vitest config in this repo inherits.
 *
 * ## Why this file exists
 *
 * An OOM on 2026-07-26 exhausted 23 GB of RAM and 4 GB of swap and the kernel killed the desktop
 * session. It was not a memory leak — measured across all 796 test files, a worker's retained heap
 * plateaus near 340 MB and its RSS tracks 1.5x that. Two unbounded quantities multiplied instead:
 *
 * 1. **Process count.** `pnpm test` fans out recursively (measured: 9 workspaces at once) and each
 *    workspace starts its own vitest, which fans out again to `availableParallelism() - 1` workers.
 *    Measured over an identical 40s window: 84 concurrent processes holding 7.1 GB uncapped versus
 *    27 holding 1.9 GB capped.
 * 2. **Heap permission per process.** V8 derives its heap limit from system RAM, not from what the
 *    process needs or what the machine has left. On this host that default is **4144 MB per
 *    worker** — and the largest worker the OOM killer reaped measured **3.8 GB**, sitting right at
 *    that ceiling. 84 workers each permitted 4 GB is 340 GB of permission written against 23 GB of
 *    real memory.
 *
 * V8 only collects aggressively as it nears its OWN limit; it cannot see system-wide pressure. So
 * the kernel reaches its limit first. Every worker it kills makes vitest redistribute that worker's
 * files to the survivors, so each survivor runs more files and climbs toward its 4 GB permission
 * faster — which is why each successive worker the killer reaped was larger than the last
 * (1.6 → 3.8 GB). That progression reads like a leak and is not one.
 *
 * ## What the numbers are
 *
 * `maxWorkers` bounds how many workers run at once; combined with `workspace-concurrency=4` in
 * `.npmrc` it bounds the PRODUCT, which is the quantity that actually overran.
 *
 * `--max-old-space-size` bounds what one worker may hold. 512 MB is roughly 3x the measured
 * per-worker peak in parallel mode (104–181 MB across all 796 files) and above the 384 MB a single
 * worker reaches when it runs every file itself. A worker that would exceed it now collects instead
 * of growing, and if some future test genuinely needs more, it fails loudly in one worker rather
 * than quietly taking the machine down.
 *
 * Both are overridable by environment variable so CI runners with different core counts, and any
 * future test that genuinely needs a larger heap, can raise them deliberately rather than by
 * editing this file.
 */

/** Invalid overrides fall back to a finite resource ceiling. */
function positiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    process.emitWarning(`${name}="${raw}" is not a positive integer — using ${fallback}.`);
    return fallback;
  }
  return parsed;
}

const MAX_WORKERS = positiveIntEnv('VITEST_MAX_WORKERS', 4);
const workerOverride = process.env.VITEST_MAX_WORKERS;
// Vitest reads this variable again after resolving the config.
if (workerOverride?.trim() && Number(workerOverride) === MAX_WORKERS)
  process.env.VITEST_MAX_WORKERS = String(MAX_WORKERS);
else delete process.env.VITEST_MAX_WORKERS;
const WORKER_HEAP_MB = positiveIntEnv('VITEST_WORKER_HEAP_MB', 512);

/**
 * Git's own environment, removed before any test runs.
 *
 * ## Why this is here and not in one test file
 *
 * Git exports `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and friends into child processes. Any
 * shell or tool that launches Vitest from such a process can pass them onward, and every `git` a
 * test spawns then inherits them — so a fixture that carefully builds its repository under
 * `mkdtemp` and passes `cwd` still writes to **the repository being pushed from**, because `GIT_DIR`
 * outranks `cwd`.
 *
 * Measured on 2026-08-05. One test file, run twice against a throwaway clone:
 *
 * ```
 * GIT_DIR=… npx vitest run scan-promotion-ancestry.test.mjs   -> branches created in the CLONE
 *           npx vitest run scan-promotion-ancestry.test.mjs   -> clone unchanged
 * ```
 *
 * In the real incident that mechanism moved `develop` onto a fixture commit, set `core.bare`,
 * registered ~20 fixture worktrees, and — because the corrupted `develop` was then what `git push`
 * pushed — rewrote the shared branch on the remote. Three times.
 *
 * ## Why deletion, and why here
 *
 * No test in this repository wants an ambient git context: every one of them either builds its own
 * repository or resolves a path explicitly. So the variables are not "usually unwanted", they are
 * never wanted, and the only reason they were ever present is that something upstream launched us.
 *
 * It lives in the shared ceiling because that is the one file every vitest config in the workspace
 * inherits — the same reason the resource limits are here. A fix in one test file would protect one
 * test file.
 */
const GIT_AMBIENT_ENV: string[] = JSON.parse(
  readFileSync(new URL('./scripts/harness/git-ambient-env.json', import.meta.url), 'utf8'),
).variables;

// DELETED, not set to ''. `GIT_DIR=` (empty) is not the same as absent — git reads the empty value
// and the fixture's own `git init` then fails, which turned a silent corruption into four red tests
// pointing at nothing. Deleting in this process is enough: vitest forks inherit its environment.
for (const name of GIT_AMBIENT_ENV) delete process.env[name];
// Git's other two sources on the machine, the system file and the XDG one; the isolated home below is the third.
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.XDG_CONFIG_HOME;

/**
 * The launching shell's vendor and product settings, removed for the same reason.
 *
 * A vendor SDK reads its destination and credentials from the environment on its own, so a gateway
 * URL in the shell moves a provider under test; and CI exports a whole fixture product, with one state
 * directory for every file of a job, where a local run has none. A test that needs either sets its own.
 */
const AMBIENT_SETTINGS =
  /^(?:ANTHROPIC|OPENAI|AZURE_OPENAI|GOOGLE|GEMINI|ROBOTA|PRODUCT|PROJECT|SERVICE|SECURITY|DEPLOY)_/iu;
for (const name of Object.keys(process.env))
  if (AMBIENT_SETTINGS.test(name)) delete process.env[name];

/**
 * The runner's home directory, replaced with an empty one before any test runs.
 *
 * ## Why this is here and not in one test file
 *
 * Four production entry points default their `userHome` parameter to the real home —
 * `createDefaultUserSettingsSources`, `createDefaultUserContributionSources`,
 * `createContributionSourcesForProjectAccess`, `UpdateCheckCache` — so any test that constructs a
 * session without threading a home reads whatever `~/.claude` and the configured user state directory (plus `~/.claude/skills`)
 * happen to hold on the machine running it. Its result then moves with the machine rather than with
 * the code, in BOTH directions: a suite can pass locally because the
 * developer has 13 unrelated skills installed and fail on CI, where there are none; or, the same
 * mechanism inverted, fail locally because of a `SessionStart` hook and pass on CI.
 *
 * That is not a property of any one test file, so a fix in one test file would protect one test
 * file. It lives in the shared ceiling for the same reason the ambient-git scrub above does: this is
 * the one file every vitest config in the workspace inherits.
 *
 * ## Why a created directory and not a path that does not exist
 *
 * A missing root and an empty root are different failures. `createNodeHostContributionSource`
 * swallows `ENOENT` and returns no reader at all, so a non-existent home makes every host-owned read
 * a no-op rather than an empty read — the two are indistinguishable from a test's point of view, and
 * only one of them is what a real user with a clean machine has. The directory is therefore created.
 *
 * ## Why the path is also published as an environment variable
 *
 * `packages/agent-framework/src/__tests__/vitest-home-isolation.test.ts` is the floor that keeps
 * this honest, and it has to be able to name the directory it expects. It asserts `os.homedir()`
 * rather than the pool: `homedir()` follows `HOME` in a forked child and not necessarily in a worker
 * thread, so pinning `pool: 'forks'` would make the floor go vacuous on a pool change instead of
 * red.
 *
 * ## Scope, stated where the reader meets it
 *
 * `HOME` is one surface. `os.tmpdir()` contents, a globally installed binary, an authenticated CLI
 * and a populated package store can satisfy an assertion the same way; this closes `HOME` and
 * nothing else. It also cannot see an assertion that passes only because host state is ABSENT —
 * such an assertion passes identically before and after this block.
 */
const ISOLATED_HOME = mkdtempSync(join(tmpdir(), 'robota-vitest-home-'));
// Every worker of the run shares it, so what one test wrote here another would read: a write fails at
// once instead, and a test that needs a writable home makes its own. Windows holds no directory to its mode.
if (process.platform !== 'win32') chmodSync(ISOLATED_HOME, 0o555);

// Corepack keeps the package manager in the home, by this rule: without it, a test that starts `pnpm`
// would fetch it from the network again in every run.
process.env.COREPACK_HOME ??= join(
  process.env.XDG_CACHE_HOME ?? process.env.LOCALAPPDATA ?? join(homedir(), '.cache'),
  'node/corepack',
);

// ASSIGNED, not deleted — the opposite of the git block above, and deliberately so. With `HOME`
// absent, `os.homedir()` falls back to the password database and hands back the real home anyway,
// which is precisely the state being removed.
process.env.HOME = ISOLATED_HOME;
process.env.USERPROFILE = ISOLATED_HOME;
process.env.AGENT_VITEST_ISOLATED_HOME = ISOLATED_HOME;

// The forks die before this process does, so nothing is still reading the directory here. `force`
// keeps a failed run from adding a second failure on the way out.
process.on('exit', () => {
  rmSync(ISOLATED_HOME, { recursive: true, force: true });
});

export const resourceCeiling = defineConfig({
  test: {
    pool: 'forks',
    maxWorkers: MAX_WORKERS,
    execArgv: [`--max-old-space-size=${WORKER_HEAP_MB}`],
    // A hang bound, not a speed assertion: no package or platform sets its own.
    testTimeout: HANG_BOUND_MS,
    hookTimeout: HANG_BOUND_MS,
  },
});

/**
 * The ceiling, plus where a suite finds the packages beside it: in their sources, so a run follows the
 * checkout and not the build last left on disk.
 *
 * A workspace that pins published SDK packages takes `fromProductSource`: an installed copy declares the
 * `source` export but ships only `dist`, and only the product packages export `product-source`.
 *
 * Vitest starts its workers with the same conditions, so Node would load the TypeScript that
 * `eventsource` exports under `source` and refuse it below node_modules: it is inlined with its importer.
 */
const fromSources = (condition: 'source' | 'product-source') =>
  mergeConfig(
    resourceCeiling,
    defineConfig({
      resolve: { conditions: [condition] },
      ssr: {
        resolve: {
          conditions: [condition],
          // Vite's own two, which naming any replaces.
          externalConditions: [condition, 'node', 'module-sync'],
        },
      },
      test: { server: { deps: { inline: [/@modelcontextprotocol\//, /eventsource/] } } },
    }),
  );

export const fromSource = fromSources('source');
export const fromProductSource = fromSources('product-source');

export default resourceCeiling;
