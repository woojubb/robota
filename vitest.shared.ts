import { defineConfig, mergeConfig } from 'vitest/config';

import './test-environment.mjs';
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
