import { rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build, type Plugin } from 'vite';

import { LOCALES } from '../../shared/contract';
import { STATIC_PAGES, staticFile } from '../../shared/static-pages';
import type * as render from './render';
import { fillShell } from './shell';

type TRenderer = typeof render;

/** Bundles the pages' renderer for node, loads it, and leaves nothing of it behind. */
async function loadRenderer(plugins: Plugin[]): Promise<TRenderer> {
  const folder = fileURLToPath(new URL('../../../dist/render', import.meta.url));
  try {
    await build({
      configFile: false,
      root: fileURLToPath(new URL('..', import.meta.url)),
      publicDir: false,
      logLevel: 'error',
      plugins,
      build: {
        ssr: fileURLToPath(new URL('./render.tsx', import.meta.url)),
        outDir: folder,
        emptyOutDir: true,
        rollupOptions: { output: { entryFileNames: 'render.mjs' } },
      },
    });
    return (await import(pathToFileURL(`${folder}/render.mjs`).href)) as TRenderer;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Writes the public pages as complete HTML beside the shell they are built from, and the sitemap that
 * lists them. `plugins` are what the renderer's own build needs to read the same sources.
 */
export function staticPages(plugins: () => Plugin[]): Plugin {
  return {
    name: 'desk:static-pages',
    apply: 'build',
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const shell = bundle['index.html'];
        if (shell?.type !== 'asset') throw new Error('The build made no index.html');
        const { renderPage, renderSitemap } = await loadRenderer(plugins());
        for (const page of STATIC_PAGES)
          for (const locale of LOCALES)
            this.emitFile({
              type: 'asset',
              fileName: staticFile(page, locale),
              source: fillShell(String(shell.source), locale, renderPage(page, locale)),
            });
        this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: renderSitemap() });
      },
    },
  };
}
