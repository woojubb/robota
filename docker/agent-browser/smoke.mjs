// Run under --network none. The fixture, including the stylesheet, exists only in each POST.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRenderer } from './server.mjs';

const url = 'https://page.invalid/article';
const html = `<!doctype html><title>Fixture</title><link rel="stylesheet" href="/page.css">
<script>document.title = 'Script ran'</script>
<section><h1>First</h1><span>Hidden by stylesheet</span>
<a href="/next">Next</a><a href="https://localhost/">Private</a>
<a href="file:///etc/hosts">File</a><iframe src="/next"></iframe>
<img src="https://absent.invalid/pic.png"></section>
<section><h2>Second</h2>${'Visible page content. '.repeat(150)}</section>`;
const css = 'body, h1, h2 {margin:0} section {height:100vh; overflow:hidden} span {display:none}';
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

const server = createRenderer().listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const submit = async (overrides, status = 200) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...fixture, ...overrides }),
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  const first = await submit({});
  assert.equal(first.url, url);
  assert.equal(first.title, 'Fixture');
  assert.match(first.text, /First/);
  assert.doesNotMatch(first.text, /Hidden|Second/);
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
  console.log('Offline browser rendering passed.');
} finally {
  await new Promise((resolve) => server.close(resolve));
}
