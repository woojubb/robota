import { fileURLToPath } from 'node:url';

import { designAssets } from '@robota-sdk/product-design/vite';
import { staticPages } from '@robota-sdk/service-kit/page-build';
import react from '@vitejs/plugin-react';
import * as vite from 'vite';

import { apiStandIn } from './src/web/dev/api-stand-in';
import { pushWorker } from './src/web/push/worker-build';

const app = fileURLToPath(new URL('.', import.meta.url));
const web = (path: string) => fileURLToPath(new URL(`src/web/${path}`, import.meta.url));

interface IStyleSheet {
  walkDecls(name: string, change: (declaration: { value: string }) => void): void;
}
/** Every browser this is for reads woff2; the second file of each slice would only be delivered. */
const onlyWoff2 = {
  postcssPlugin: 'assistant-only-woff2',
  // At once, because the build gives the files their names in this step too.
  Once(sheet: IStyleSheet) {
    sheet.walkDecls('src', (declaration) => {
      declaration.value = declaration.value.replace(
        /,\s*url\([^)]+\.woff\)\s*format\('woff'\)/gu,
        '',
      );
    });
  },
};

export default vite.defineConfig({
  root: web(''),
  publicDir: 'public',
  plugins: [
    designAssets,
    react(),
    staticPages({
      app,
      vite,
      renderer: 'static/render.tsx',
      shell: 'site/site.html',
      shellOnly: true,
      plugins: () => [designAssets],
      fonts: {
        from: '@fontsource/ibm-plex-sans-kr',
        weights: [400, 500, 600],
        words: ['site', 'legal'].flatMap((section) =>
          ['ko', 'en'].map((locale) => `src/web/messages/${section}/${locale}.json`),
        ),
      },
    }),
    pushWorker(web('push/worker.ts')),
    apiStandIn(),
  ],
  css: { postcss: { plugins: [onlyWoff2] } },
  build: {
    outDir: fileURLToPath(new URL('dist/web', import.meta.url)),
    emptyOutDir: true,
    // The pages' policy allows no font or picture from inside a style sheet.
    assetsInlineLimit: 0,
    rollupOptions: { input: { index: web('index.html') } },
  },
});
