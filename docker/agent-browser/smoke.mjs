// Run under --network none. The fixture, including the stylesheet, exists only in each POST.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { documentOf } from './render.mjs';
import { createSessions } from './sessions.mjs';
import { checkClicks } from './click-smoke.mjs';
import { createRenderer } from './server.mjs';
import './stdio-smoke.mjs';

const url = 'https://page.invalid/article';
const html = `<!doctype html><title>Fixture</title><link rel="stylesheet" href="/page.css">
<script>document.title = 'Script ran'</script>
<section><h1>First</h1><span>Hidden by stylesheet</span>
<div class="collapsed"><a href="/clipped">Clipped</a></div>
<div class="covered"><a href="/covered">Covered</a><div class="cover"></div></div>
<div class="covered"><a href="/behind">Behind</a><div class="cover passive"></div></div>
<a href="/next"><strong>Next</strong><i class="collapsed">Concealed</i></a>
<div class="partial">Uncovered
Truncated</div>
<a class="passive" href="/disabled">Not clickable</a>
<a href="https://localhost/">Private</a>
<a href="file:///etc/hosts">File</a><iframe src="/next"></iframe>
<img src="https://absent.invalid/pic.png"></section>
<section><h2>Second</h2>${'Visible page content. '.repeat(150)}</section>`;
const css = `body, h1, h2 {margin:0} section {height:100vh; overflow:hidden} span {display:none}
.collapsed {display:block; height:0; overflow:hidden}
.partial {height:32px; line-height:32px; white-space:pre; overflow:hidden}
.covered {position:relative}
.cover {position:absolute; inset:0; background:white}
.passive {pointer-events:none}`;
const sheet = {
  url: 'https://page.invalid/page.css',
  contentType: 'text/css',
  base64: Buffer.from(css).toString('base64'),
};
const fixture = { url, html, offset: 0, assets: [sheet] };

function checkCapture({ jpeg, width, height }) {
  assert.ok(jpeg.length <= 16_384);
  const bytes = Buffer.from(jpeg, 'base64');
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  const header = bytes.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(header > 0);
  assert.equal(bytes.readUInt16BE(header + 5), height);
  assert.equal(bytes.readUInt16BE(header + 7), width);
  assert.ok(width > 0 && height > 0);
}

let now = 0;
const server = createRenderer(() => now).listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const send = async (body, status = 200) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  const submit = (overrides, status) => send({ ...fixture, ...overrides }, status);
  await checkClicks(submit, send, () => {
    now += 45_000;
  });
  const first = await submit({});
  assert.equal(first.interaction, undefined);
  assert.equal(first.url, url);
  assert.equal(first.title, 'Fixture');
  assert.match(first.text, /First/);
  assert.match(first.text, /Next/);
  assert.match(first.text, /Uncovered/);
  assert.match(first.text, /Not clickable/);
  assert.doesNotMatch(first.text, /Hidden|Second|Clipped|Covered|Behind|Concealed|Truncated/);
  assert.deepEqual(first.links, [{ name: 'Next', url: 'https://page.invalid/next' }]);
  checkCapture(first.capture);

  const next = await submit({ offset: 1 });
  assert.match(next.text, /Second/);
  assert.doesNotMatch(next.text, /First/);
  assert.deepEqual(next.links, []);
  checkCapture(next.capture);
  assert.notEqual(first.capture.jpeg, next.capture.jpeg);
  await submit({ assets: [{ ...sheet, url: 'https://other.invalid/page.css' }] }, 400);
  await submit({ url: 'https://127.0.0.1/' }, 400);
  await submit({ offset: 16 }, 400);
  await submit({ html: '<script>document.write("Fake")</script>' }, 422);
  const search =
    '<form method="get" action="/search"><input type="search" name="q"><button>Find</button></form>';
  const bundle = {
    url: 'https://page.invalid/app.js',
    contentType: 'application/javascript',
    base64: Buffer.from(
      `
      document.body.insertAdjacentHTML('beforeend', '<a href="/result">Rendered link</a>${search}');
      document.forms[0].submit();
      document.elementFromPoint = () => null;
      Object.defineProperty(document, 'title', { get: () => 'Spoofed title' });
      window.scrollTo = () => document.body.remove();
    `,
    ).toString('base64'),
  };
  const client = `<!doctype html><body>
    <script>
      document.title = 'Client page';
      try { eval("document.body.append('Unexpected eval')") } catch {}
      if (window.open('about:blank')) document.body.append('Unexpected popup');
      fetch('/app.js').then(() => document.body.append('Unexpected request')).catch(() => {});
    </script>
    <noscript><p>Unexpected fallback asking to enable JavaScript</p></noscript>
    <script src="/app.js"></script>
    <img src="/absent" onerror="document.body.append('Unexpected handler')">
    <iframe srcdoc="bad"></iframe>`;
  const staticPage = await submit({ html: '<noscript><p>Static fallback</p></noscript>' });
  assert.match(staticPage.text, /Static fallback/);
  const dynamic = await submit({ html: client, scriptAssets: [bundle], scripts: true });
  assert.equal(dynamic.title, 'Client page');
  assert.match(dynamic.text, /Rendered link/);
  assert.doesNotMatch(dynamic.text, /Unexpected/);
  assert.deepEqual(dynamic.links, [{ name: 'Rendered link', url: 'https://page.invalid/result' }]);
  assert.deepEqual(dynamic.search, { action: 'https://page.invalid/search', field: 'q' });
  checkCapture(dynamic.capture);
  const restricted = await submit({
    scripts: true,
    policy: "script-src 'none'; report-uri https://reports.invalid",
    scriptAssets: [bundle],
    html: '<title>Static</title><p>Host policy</p>' + client,
  });
  assert.equal(restricted.title, 'Static');
  assert.equal(restricted.search, undefined);
  assert.doesNotMatch(restricted.text, /Rendered link/);
  await submit({ scripts: true, policy: "script-src 'none'\r\ninvalid" }, 400);
  await submit({ scripts: true, policy: 'a'.repeat(8193) }, 400);
  await submit({ scripts: 'yes' }, 400);
  await submit({ assets: [bundle] }, 400);
  await submit({ scripts: true, assets: [bundle] }, 400);
  await submit({ scriptAssets: [bundle] }, 400);
  await submit({ scripts: true, scriptAssets: [sheet] }, 400);
  await submit({ scripts: true, scriptAssets: Array(8).fill(bundle) }, 400);
  await submit(
    { scripts: true, scriptAssets: [{ ...bundle, url: 'https://other.invalid/app.js' }] },
    400,
  );
  await submit(
    { scripts: true, html: '<p>Page</p><script>history.replaceState(null,"","/else")</script>' },
    422,
  );

  for (const form of [
    search.replace('get', 'post'),
    search.replace('/search', 'https://other.invalid/search'),
    search.replace('/search', '/search?foo=1'),
    search.replace('/search', '/other'),
    search.replace('<button>', '<button formaction="/other">'),
    search.replace('<input', '<input type="hidden" name="token"><input'),
    search.replace('<input', '<input value="prefilled"'),
    search.replace('<input', '<input hidden'),
    search.replace('<input', '<input style="opacity:0"'),
    search.replace('/search', 'blob:https://page.invalid/search'),
    search.replace('<input', '<input autocomplete="current-password"'),
    search.replace('<form', '<form id="test"') + '<input type="hidden" name="x" form="test">',
    search.replace('<input', '<input style="pointer-events:none"'),
    search + search,
  ]) {
    assert.equal((await submit({ html: '<p>Page</p>' + form })).search, undefined);
  }
  const cancelled = new AbortController();
  const inFlight = createSessions(Date.now).run(
    { document: documentOf({ ...fixture, interactive: true, scripts: true }) },
    cancelled.signal,
  );
  cancelled.abort();
  await assert.rejects(inFlight, { name: 'AbortError' });
  const after = await submit({ html: '<p>Page</p>' + search });
  assert.deepEqual(after.search, dynamic.search);
  console.log('Offline browser rendering passed.');
} finally {
  await new Promise((resolve) => server.close(resolve));
}
