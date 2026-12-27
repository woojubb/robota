import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { staticPages } from '@robota-sdk/service-kit/page-build';
import react from '@vitejs/plugin-react';
import {
  build,
  defaultClientConditions,
  defineConfig,
  transformWithEsbuild,
  type Plugin,
} from 'vite';

import { fillEmbedOrigins } from './src/shared/embed-script';
import { readEmbedScript } from './src/web/embed/build';
import { apiStandIn } from './src/web/dev/api-stand-in';
import { CHAT_SECTIONS, NOT_SITE_SECTIONS } from './src/web/message-sections';

const app = fileURLToPath(new URL('.', import.meta.url));
const web = (path: string) => fileURLToPath(new URL(`src/web/${path}`, import.meta.url));

/** What each page shows of the one message file of a language, so a visitor does not load the site's text. */
const SECTIONS: Record<string, (section: string) => boolean> = {
  chat: (section) => (CHAT_SECTIONS as readonly string[]).includes(section),
  site: (section) => !(NOT_SITE_SECTIONS as readonly string[]).includes(section),
};

function messageSections(): Plugin {
  return {
    name: 'desk:message-sections',
    enforce: 'pre',
    async load(id) {
      const [, file, page] = /^(.*\/messages\/\w+\.json)\?(\w+)$/u.exec(id) ?? [];
      const shown = page && SECTIONS[page];
      if (!file || !shown) return undefined;
      this.addWatchFile(file);
      const messages = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
      return JSON.stringify(
        Object.fromEntries(Object.entries(messages).filter(([section]) => shown(section))),
      );
    },
  };
}

/**
 * `/embed.js`, at a fixed address because other people's websites name it, with its words filled in. The
 * address it was answered at is filled in by whoever answers.
 */
function embedScript(): Plugin {
  return {
    name: 'desk:embed-script',
    configureServer(server) {
      server.middlewares.use('/embed.js', (request, response, next) => {
        readEmbedScript().then((source) => {
          response.setHeader('content-type', 'text/javascript; charset=utf-8');
          response.end(fillEmbedOrigins(source, [`http://${request.headers.host}`]));
        }, next);
      });
    },
    async generateBundle() {
      const { code } = await transformWithEsbuild(await readEmbedScript(), 'embed.js', {
        minify: true,
        target: 'es2020',
        charset: 'utf8',
      });
      this.emitFile({ type: 'asset', fileName: 'embed.js', source: code });
    },
  };
}

/** Two pages from one build: the site and owner's desk, and the chat a visitor opens or a site embeds. */
export default defineConfig({
  resolve: { conditions: ['source', ...defaultClientConditions] },
  root: web(''),
  publicDir: 'public',
  plugins: [
    messageSections(),
    react(),
    embedScript(),
    staticPages({
      app,
      build,
      renderer: 'static/render.tsx',
      shell: 'index.html',
      plugins: () => [messageSections()],
    }),
    apiStandIn(),
  ],
  build: {
    outDir: fileURLToPath(new URL('dist/web', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: { input: { index: web('index.html'), chat: web('chat.html') } },
  },
});
