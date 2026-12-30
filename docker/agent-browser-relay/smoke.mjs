// Feed this file to node inside the running relay. The document is entirely synthetic.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const token = readFileSync('/run/secrets/relay-token', 'utf8').replace(/\n$/u, '');
const document = {
  url: 'https://page.invalid/article',
  offset: 0,
  assets: [],
  interactive: true,
  scripts: true,
  html: `<title>Fixture</title><button>Reveal</button><p>Ready</p>
    <script>
      document.querySelector("button").addEventListener("click", event => {
        if (event.isTrusted) document.querySelector("p").textContent = "Selected";
      });
    </script>`,
};

async function post(body, expected = 200) {
  const response = await fetch('http://127.0.0.1:8080/render', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(expected === 403 ? {} : { authorization: 'Bearer ' + token }),
    },
    signal: AbortSignal.timeout(20_000),
    redirect: 'error',
    body: JSON.stringify(body),
  });
  assert.equal(response.status, expected);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

function click(page) {
  const { handle, targets } = page.interaction;
  assert.equal(targets.length, 1);
  const [{ x, y, kind }] = targets;
  assert.equal(kind, 'button');
  return { click: { handle, x, y } };
}

await post(document, 403);
const first = await post(document);
assert.ok(first.capture?.jpeg && first.text.includes('Ready'));
const action = click(first);
const next = await post(action);
assert.ok(next.text.includes('Selected') && next.capture.jpeg !== first.capture.jpeg);
await post(action, 502);
await post({ release: next.interaction.handle });
await post(click(next), 502);
console.log('Authentication, capture, click, replay refusal and release passed.');
