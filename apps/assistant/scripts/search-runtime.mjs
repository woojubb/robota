import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import { buildSync } from 'esbuild';

// Node accepts fetch options that Workers may reject before making the first request.
const desk = `
  import { createTemporarySearch } from '../src/server/data/temporary-search.ts';
  import { createHost } from '../src/server/person/host.ts';
  export default {
    async test() {
      const search = createTemporarySearch('fixture');
      const host = createHost({
        PLATFORM_URL: 'https://platform.invalid',
        PLATFORM_KEY: 'fixture',
        TEST_BROWSER_ACCESS: 't'.repeat(43),
        TEST_BROWSER_USERS: 'owner'
      }, () => ({ person: 'fixture', endUser: 'owner' }), () => {});
      if (!host.testBrowserAllowed('test@example.org')) throw new Error('Missing browser access');
      for (const status of [200, 302, 307]) {
        const results = await search(String(status)).catch(error => error.message);
        const calls = await (await fetch('https://fixture.invalid/count')).json();
        if (calls !== 1) throw new Error(status + ': expected one request, got ' + calls);
        if (status === 200) {
          if (results.length !== 1 || results[0].title !== 'Found') throw new Error('Missing hit');
        } else if (results !== 'Lookup unavailable') throw new Error('Accepted redirect ' + status);

        const run = await host.platform.putRun('browser-' + status, {
          capability: 'agent.run@1', endUserId: 'owner',
          request: { input: 'View', web: { browser: true, browserHost: 'test' } }
        }).catch(error => error.code);
        const sent = await (await fetch('https://fixture.invalid/count')).json();
        // The client retries an unanswered PUT once at its original destination.
        if (status === 200) {
          if (run.id !== 'browser-200' || sent !== 1) throw new Error('Missing browser submission');
        } else if (run !== 'network' || sent !== 2) throw new Error('Unsafe browser redirect ' + status);
      }
      console.log('desk-search-cases-completed');
    }
  };
`;

const provider = `
  let calls = 0;
  export default {
    async fetch(request) {
      if (request.url === 'https://fixture.invalid/count') {
        const count = calls;
        calls = 0;
        return Response.json(count);
      }
      // Count even rejected second hops, including a 302 that changes POST to GET.
      calls++;
      if (request.url.startsWith('https://platform.invalid/v1/runs/browser-')) {
        if (request.method !== 'PUT' || request.headers.get('authorization') !== 'Bearer fixture' ||
            request.headers.get('x-robota-browser-access') !== 't'.repeat(43))
          return new Response(null, { status: 403 });
        const status = Number(request.url.split('-').pop());
        if (status === 200) return Response.json({ id: 'browser-200' });
        // Untrusted redirect bodies must never become a platform error or a result.
        return Response.json({ error: { code: 'forbidden' } },
          { status, headers: { location: 'https://other.invalid/' } });
      }
      if (request.url !== 'https://api.search.brave.com/res/v1/web/search' ||
          request.method !== 'POST' || request.headers.get('X-Subscription-Token') !== 'fixture')
        return new Response(null, { status: 403 });
      const status = Number((await request.json()).q);
      if (status === 200)
        return Response.json({ web: { results: [{ title: 'Found', url: 'https://example.org/' }] } });
      return Response.redirect('https://other.invalid/', status);
    }
  };
`;

export function checkSearchRuntime() {
  const config = new URL('../wrangler.jsonc', import.meta.url);
  const {
    compatibility_date: date,
    compatibility_flags: flags = [],
    alias,
  } = runInNewContext(`(${readFileSync(config, 'utf8')})`);
  const { default: workerd } = createRequire(import.meta.url)('workerd');
  const cwd = mkdtempSync(join(tmpdir(), 'desk-search-'));
  try {
    buildSync({
      stdin: { contents: desk, resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
      alias: Object.fromEntries(
        Object.entries(alias).map(([name, path]) => [name, fileURLToPath(new URL(path, config))]),
      ),
      conditions: ['workerd', 'worker', 'browser'],
      bundle: true,
      format: 'esm',
      outfile: join(cwd, 'desk.js'),
    });
    writeFileSync(join(cwd, 'provider.js'), provider);
    writeFileSync(
      join(cwd, 'test.capnp'),
      `
      using Workerd = import "/workerd/workerd.capnp";
      const config :Workerd.Config = (services = [
        (name = "internet", network = (allow = [])),
        (name = "desk", worker = (compatibilityDate = "${date}", compatibilityFlags = ${JSON.stringify(flags)}, globalOutbound = "provider",
          modules = [(name = "desk.js", esModule = embed "desk.js")])),
        (name = "provider", worker = (compatibilityDate = "${date}",
          modules = [(name = "provider.js", esModule = embed "provider.js")]))
      ]);
    `,
    );
    const run = spawnSync(workerd, ['test', 'test.capnp'], {
      cwd,
      encoding: 'utf8',
      timeout: 10000,
      env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
    });
    if (run.error) throw run.error;
    if (run.status !== 0 || !(run.stdout + run.stderr).includes('desk-search-cases-completed'))
      throw new Error('Native search and browser preflight failed: ' + run.stderr);
    return 'Desk search and browser submission: native fetch passed (synthetic 200, 302 and 307, no redirects followed)';
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
