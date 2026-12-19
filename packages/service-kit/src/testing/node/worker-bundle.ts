import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import { build } from 'esbuild';

const repository = fileURLToPath(new URL('../../../../../', import.meta.url));

/**
 * Bundles a Worker's entry as its delivery does, to see what ends up in it without delivering. `alias`:
 * the files that stand for packages.
 */
export async function workerBundle(
  entry: string,
  alias: Record<string, string> = {},
): Promise<{
  /** Minified. */
  bytes: number;
  nodeBuiltins: string[];
  /** The files with code in the bundle, as paths from the root of the repository. */
  modules: string[];
}> {
  const { metafile } = await build({
    absWorkingDir: repository,
    entryPoints: [entry],
    alias,
    outfile: 'worker.js',
    bundle: true,
    write: false,
    metafile: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    logLevel: 'silent',
    plugins: [
      {
        name: 'runtime-modules',
        setup: (builder) =>
          // esbuild reads the filter as Go does, which knows no `u` flag.
          builder.onResolve({ filter: /.*/ }, ({ path }) =>
            path.startsWith('cloudflare:') || isBuiltin(path)
              ? { path, external: true }
              : undefined,
          ),
      },
    ],
  });
  const [output] = Object.values(metafile.outputs);
  if (!output) throw new Error(`${entry} made no bundle`);
  return {
    bytes: output.bytes,
    nodeBuiltins: output.imports.map(({ path }) => path).filter(isBuiltin),
    modules: Object.entries(output.inputs)
      .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
      .map(([file]) => file)
      .sort(),
  };
}

/** The same for the Worker that a `wrangler.jsonc` describes, with the aliases it is delivered with. */
export function deliveredBundle(config: URL): ReturnType<typeof workerBundle> {
  // JSON with comments and trailing commas is an expression of JavaScript.
  const { main, alias = {} } = runInNewContext(`(${readFileSync(config, 'utf8')})`) as {
    main: string;
    alias?: Record<string, string>;
  };
  const at = (path: string) => fileURLToPath(new URL(path, config));
  const files = Object.entries(alias).map(([name, path]) => [name, at(path)]);
  return workerBundle(at(main), Object.fromEntries(files) as Record<string, string>);
}
