/** The part of the web build that makes the pages outside: complete HTML for each page and language. */
import { readFile, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build, type Plugin } from 'vite';

import { LOCALES } from '../../shared/contract';
import { STATIC_PAGES, staticFile } from '../../shared/static-pages';
import { fontSheet, siteFonts } from './fonts';
import type * as render from './render';
import { fillShell } from './shell';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const SHELL = 'site/site.html';
const FONTS = 'virtual:site-fonts.css';

/** The service's own address has one home, the Worker's configuration; the first one is production's. */
async function readOrigin(): Promise<string> {
  const file = await readFile(at('../../../wrangler.jsonc'), 'utf8');
  const origin = /"PUBLIC_URL": "(https:\/\/[^"/]+)"/u.exec(file)?.[1];
  if (!origin) throw new Error('wrangler.jsonc has no PUBLIC_URL');
  return origin;
}

async function readWords(): Promise<string> {
  const files = ['site', 'legal'].flatMap((section) =>
    LOCALES.map((locale) => readFile(at(`../messages/${section}/${locale}.json`), 'utf8')),
  );
  return (await Promise.all(files)).join('');
}

/** Bundles the drawing of the pages for node, loads it, and leaves nothing of it behind. */
async function loadRenderer(): Promise<typeof render> {
  const folder = at('../../../dist/render');
  try {
    await build({
      configFile: false,
      root: at('..'),
      publicDir: false,
      logLevel: 'error',
      esbuild: { jsx: 'automatic' },
      build: {
        ssr: at('./render.tsx'),
        outDir: folder,
        emptyOutDir: true,
        rollupOptions: { output: { entryFileNames: 'render.mjs' } },
      },
    });
    return (await import(pathToFileURL(`${folder}/render.mjs`).href)) as typeof render;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export function staticPages(): Plugin {
  return {
    name: 'assistant:static-pages',
    apply: 'build',
    config: () => ({
      build: {
        // A small slice of the typeface inside the style sheet would be refused by the pages' policy.
        assetsInlineLimit: (file: string) => (/\.woff2?$/u.test(file) ? false : undefined),
        rollupOptions: { input: { site: at(`../${SHELL}`) } },
      },
    }),
    resolveId: (id) => (id === FONTS ? fontSheet() : undefined),
    load: async (id) => (id === fontSheet() ? siteFonts(await readWords()) : undefined),
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const shell = bundle[SHELL];
        if (shell?.type !== 'asset') throw new Error(`The build made no ${SHELL}`);
        delete bundle[SHELL];
        const emit = (fileName: string, source: string) =>
          this.emitFile({ type: 'asset', fileName, source });
        const [origin, { renderPage, renderRobots, renderSitemap }] = await Promise.all([
          readOrigin(),
          loadRenderer(),
        ]);
        for (const page of STATIC_PAGES)
          for (const locale of LOCALES)
            emit(
              staticFile(page, locale),
              fillShell(String(shell.source), page, locale, renderPage(page, locale, origin)),
            );
        emit('sitemap.xml', renderSitemap(origin));
        emit('robots.txt', renderRobots(origin));
      },
    },
  };
}
