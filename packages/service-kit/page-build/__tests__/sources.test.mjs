import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as vite from 'vite';
import { expect, it, onTestFinished } from 'vitest';

import { staticPages } from '../index.mjs';

it('builds the browser and static pages from package sources before dist exists', async () => {
  const app = await mkdtemp(join(await realpath(tmpdir()), 'page-sources-'));
  onTestFinished(() => rm(app, { recursive: true, force: true }));
  const web = join(app, 'src/web');
  await mkdir(web, { recursive: true });
  await writeFile(join(app, 'wrangler.jsonc'), '{"PUBLIC_URL": "https://example.test"}');
  await writeFile(
    join(app, 'package.json'),
    JSON.stringify({
      name: 'fixture-ui',
      exports: { './react': { source: './src/react.ts', default: './dist/react.js' } },
    }),
  );
  await writeFile(join(app, 'src/react.ts'), 'export const title = "Source title";');
  await writeFile(
    join(web, 'index.html'),
    '<script type="module">import { title } from "fixture-ui/react"; document.title = title;</script>',
  );
  await writeFile(
    join(web, 'render.ts'),
    `import { title } from 'fixture-ui/react';
     export const renderSite = () => [{ fileName: 'page.html', source: title }];`,
  );

  const { output } = await vite.build({
    root: web,
    configFile: false,
    logLevel: 'silent',
    plugins: [staticPages({ app, vite, renderer: 'render.ts', shell: 'index.html' })],
    build: { write: false },
  });
  expect(output.find((file) => file.isEntry).code).toContain('Source title');
  expect(output.find((file) => file.fileName === 'page.html').source).toBe('Source title');
});
