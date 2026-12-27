// The part of a service's web build that makes its public pages: it lets the service's own renderer draw them
// and puts the files it answers with beside the rest. Plain JavaScript, because a bundler's configuration is
// read by Node as it is. The host supplies its bundler and the defaults for each environment.
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { fontSheet, siteFonts } from './fonts.mjs';

export { facesFor } from './fonts.mjs';

/** What a style sheet of the pages imports for the typeface. */
const FONTS = 'virtual:site-fonts.css';

/** The service's own address has one home, the Worker's configuration; the first one is production's. */
async function readOrigin(app) {
  const file = await readFile(join(app, 'wrangler.jsonc'), 'utf8');
  const origin = /"PUBLIC_URL": "(https:\/\/[^"/]+)"/u.exec(file)?.[1];
  if (!origin) throw new Error('wrangler.jsonc has no PUBLIC_URL');
  return origin;
}

/** Bundles the renderer for Node, loads it, and leaves nothing of it behind. */
async function loadRenderer({ app, web, vite, renderer, plugins }) {
  const folder = join(app, 'dist/render');
  try {
    await vite.build({
      configFile: false,
      ssr: { resolve: fromWorkspace(vite.defaultServerConditions) },
      root: web,
      publicDir: false,
      logLevel: 'error',
      plugins: plugins(),
      esbuild: { jsx: 'automatic' },
      build: {
        ssr: join(web, renderer),
        outDir: folder,
        emptyOutDir: true,
        rollupOptions: { output: { entryFileNames: 'render.mjs' } },
      },
    });
    return await import(pathToFileURL(join(folder, 'render.mjs')).href);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * - `app`: the folder of the service; its pages are under `src/web`.
 * - `vite`: the bundler used by the app for its browser and server builds.
 * - `renderer`: a module under `src/web` with `renderSite({ origin, shell })`, which answers with the files.
 * - `shell`: the html under `src/web` the pages are put into; `shellOnly` when it is no page itself.
 * - `plugins`: what the renderer's own build needs to read the same sources.
 * - `fonts`: `{ from, weights, words }`, the typeface in the slices the words in these files need.
 */
export function staticPages(options) {
  return [
    {
      name: 'service-kit:page-sources',
      config: () => ({ resolve: fromWorkspace(options.vite.defaultClientConditions) }),
    },
    renderPages(options),
  ];
}

// The renderer runs a separate build without the app config. Neither build requires a prior SDK build.
const fromWorkspace = (defaults) => ({ conditions: ['source', ...defaults] });

function renderPages({ app, vite, renderer, shell, shellOnly = false, plugins = () => [], fonts }) {
  const web = join(app, 'src/web');
  const sheet = fonts && fontSheet(app, fonts.from);
  return {
    name: 'service-kit:static-pages',
    apply: 'build',
    config: () => ({
      build: {
        // A small slice of the typeface inside the style sheet would be refused by the pages' policy.
        ...(fonts
          ? { assetsInlineLimit: (file) => (/\.woff2?$/u.test(file) ? false : undefined) }
          : {}),
        ...(shellOnly ? { rollupOptions: { input: { site: join(web, shell) } } } : {}),
      },
    }),
    resolveId: (id) => (sheet && id === FONTS ? sheet : undefined),
    load: async (id) => (sheet && id === sheet ? siteFonts(app, fonts) : undefined),
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const built = bundle[shell];
        if (built?.type !== 'asset') throw new Error(`The build made no ${shell}`);
        if (shellOnly) delete bundle[shell];
        const [origin, { renderSite }] = await Promise.all([
          readOrigin(app),
          loadRenderer({ app, web, vite, renderer, plugins }),
        ]);
        for (const file of renderSite({ origin, shell: String(built.source) }))
          this.emitFile({ type: 'asset', ...file });
      },
    },
  };
}
