// Feed this file to node inside the running relay. Only synthetic documents are rendered.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const token = readFileSync('/run/secrets/relay-token', 'utf8').replace(/\n$/u, '');
const document = (name) => ({
  url: 'https://page.invalid/article',
  offset: 0,
  assets: [],
  interactive: true,
  scripts: true,
  html: `<title>Fixture</title><button>Reveal</button><p>Ready ${name}</p>
    <script>
      document.querySelector("button").addEventListener("click", event => {
        if (event.isTrusted) document.querySelector("p").textContent = "Selected ${name}";
      });
    </script>`,
});

async function post(scope, request, expected = 200) {
  const response = await fetch('http://127.0.0.1:8080/render', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(expected === 403 ? {} : { authorization: 'Bearer ' + token }),
    },
    signal: AbortSignal.timeout(20_000),
    redirect: 'error',
    body: JSON.stringify({ scope, request }),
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

const count = Number(process.env.SMOKE_COUNT ?? 2);
assert.ok(Number.isInteger(count) && count >= 2 && count <= 10);
const names = Array.from({ length: count }, (_, i) => 'Fixture-' + i);
const scopes = names.map(() => randomBytes(32).toString('hex'));
function check(page, index, state) {
  assert.ok(page.capture?.jpeg);
  assert.ok(page.text.includes(state + ' ' + names[index]));
  for (const other of names) if (other !== names[index]) assert.ok(!page.text.includes(other));
}

await post(scopes[0], document(names[0]), 403);
const opened = await Promise.all(scopes.map((scope, i) => post(scope, document(names[i]))));
opened.forEach((page, i) => check(page, i, 'Ready'));
assert.equal(new Set(opened.map((page) => page.interaction.handle)).size, count);
if (count === 10) {
  await post(randomBytes(32).toString('hex'), document('Overflow'), 429);
  console.log('ISOLATED_VIEWS_ACTIVE=10 OVERFLOW=429');
}

// Keep every view open while trying each other scope's action and release.
for (let shift = 1; shift < count; shift++) {
  await Promise.all(
    scopes.map(async (scope, i) => {
      const other = opened[(i + shift) % count];
      await post(scope, click(other), 502);
      await post(scope, { release: other.interaction.handle }, 502);
    }),
  );
}
await Promise.all(
  scopes.map(async (scope, i) => {
    const first = opened[i];
    const action = click(first);
    const next = await post(scope, action);
    check(next, i, 'Selected');
    assert.notEqual(next.capture.jpeg, first.capture.jpeg);
    await post(scope, action, 502);
    await post(scope, { release: next.interaction.handle });
    await post(scope, click(next), 502);
  }),
);
console.log(count + ' simultaneous captures, crossed-action refusal, clicks, replay refusal and release passed.');
