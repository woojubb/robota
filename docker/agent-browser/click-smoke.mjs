// The controls are offline. Only a genuine pointer event on the retained tab can reveal the result.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const html = `<!doctype html><body>
  <h1>Choose a color</h1>
  <button type="button" id="first"><span>Green</span></button>
  <button type="button" id="second">Blue</button>
  <a href="/details"><strong>Details</strong></a>
  <form id="order" action="/save"><button>Submit</button></form>
  <button form="order" type="button">Form action</button>
  <button aria-disabled="true">Blocked</button>
  <button disabled>No</button>
  <button style="opacity:0">Invisible</button>
  <button hidden>Hidden</button>
  <button style="pointer-events:none">Ignored</button>
  <a href="https://other.invalid/test">Foreign</a>
  <a download href="/file">Download</a>
  <a target="_blank" href="/tab">Open new tab</a>
  <div style="position:relative;display:inline-block"><button>Covered</button>
    <div style="position:absolute;inset:0;background:white;pointer-events:none"></div>
  </div>
  <output></output>
  <script>
    let count = 0;
    document.addEventListener("click", event => {
      if (!event.isTrusted || event.detail !== 1) return;
      document.querySelector("output").textContent = "Selected " +
        event.target.closest("button,a").innerText + " " + (++count);
    });
  </script>`;
const control = { html, interactive: true, scripts: true };

function click(view, index) {
  const { handle, targets } = view.interaction;
  const { x, y } = targets[index];
  return { click: { handle, x, y } };
}

export async function checkClicks(submit, send, advance) {
  await submit({ interactive: 'true' }, 400);
  await send({ click: { handle: 'unknown', x: 1, y: 1 } }, 400);
  await send({ release: 'unknown' }, 400);
  await send({ click: { handle: '0'.repeat(64), x: 1, y: 1 } }, 422);
  await checkInline(submit, send);
  await checkSameTab(submit, send);
  await checkSequence(submit, send);
  await checkLifetime(submit, send, advance);
  await checkCoordinates(submit, send);
  await checkReplaced(submit, send);
}

async function checkSameTab(submit, send) {
  const links = `
    <a href="/same" target="_self">Current tab</a>
    <a href="/case" target="_SeLf">Current tab again</a>
    <a href="/named" target="another">Named window</a>
    <a href="/blank" target="_blank">New window</a>
    <a href="/parent" target="_parent">Parent window</a>
    <a href="/extra" target="_self ">Other target</a>
    <a href="/file" target="_self" download>Save a file</a>
    <a href="https://other.invalid/page" target="_self">Another site</a>`;
  const page = await submit({ ...control, html: links });
  assert.deepEqual(
    page.interaction?.targets.map((t) => t.kind),
    ['link', 'link'],
  );
  assert.deepEqual(await send(click(page, 0)), { follow: 'https://page.invalid/same' });
  const base = await submit({ ...control, html: '<base target="_blank">' + links });
  assert.equal(base.interaction, undefined);
  // A large catalog still has only a handful of clickable entries in the viewport.
  const row =
    '<tr><td><a href="/other">Other item</a></td><td>Distribution</td>' +
    '<td>Archive</td><td>Build</td><td>Platform</td><td>' +
    'a'.repeat(160) +
    '</td></tr>';
  const catalog = await submit({
    ...control,
    assets: [],
    html:
      '<!doctype html><h1>Catalog</h1><a href="/item">Latest item</a>' +
      '<div hidden><table>' +
      row.repeat(11000) +
      '</table></div>',
  });
  assert.match(catalog.text, /Latest item/);
  assert.doesNotMatch(catalog.text, /Other item/);
  assert.equal(catalog.interaction?.targets.length, 1);
  assert.deepEqual(await send(click(catalog, 0)), { follow: 'https://page.invalid/item' });
  const changed = await submit({
    ...control,
    html: `<a href="/same" target="_self">Current tab</a><script>
      document.querySelector('a').addEventListener('pointerdown', () => {
        const base = document.createElement('base');
        base.target = '_blank';
        document.head.append(base);
      });
    </script>`,
  });
  await send(click(changed, 0), 422);
}

async function checkSequence(submit, send) {
  const page = await submit(control);
  assert.ok(page.interaction, 'a visual request should retain a clickable frame');
  assert.match(page.interaction.handle, /^[a-f0-9]{64}$/u);
  assert.deepEqual(
    page.interaction.targets.map((t) => t.kind),
    ['button', 'button', 'link'],
  );
  for (const point of page.interaction.targets) {
    assert.deepEqual(Object.keys(point).sort(), ['kind', 'x', 'y']);
    assert.ok(Number.isInteger(point.x) && point.x >= 0 && point.x < page.capture.width);
    assert.ok(Number.isInteger(point.y) && point.y >= 0 && point.y < page.capture.height);
  }
  const first = click(page, 1);
  const after = await send(first);
  assert.match(after.text, /Selected Blue 1/);
  assert.notEqual(page.capture.jpeg, after.capture.jpeg);
  assert.notEqual(page.interaction.handle, after.interaction.handle);
  await send(first, 422);
  const again = await send(click(after, 0));
  assert.match(again.text, /Selected Green 2/);
  assert.deepEqual(await send(click(again, 2)), { follow: 'https://page.invalid/details' });
  await send(click(again, 2), 422);
}

async function checkLifetime(submit, send, advance) {
  const a = await submit(control);
  const b = await submit({ ...control, html: html.replace('Blue', 'Azure') });
  assert.notEqual(a.interaction.handle, b.interaction.handle);
  const invalid = click(a, 0);
  await send({ ...invalid, url: a.url }, 400);
  await send({ click: { ...invalid.click, text: 'abc' } }, 400);
  await send({ click: { ...invalid.click, x: 1.5 } }, 400);
  await send({ click: { ...invalid.click, x: -1 } }, 422);
  await send(invalid, 422);
  const after = await send(click(b, 1));
  assert.match(after.text, /Selected Azure 1/);
  const release = { release: after.interaction.handle };
  assert.deepEqual(await send(release), {});
  assert.deepEqual(await send(release), {});
  await send(click(after, 1), 422);
  const expired = await submit(control);
  advance();
  await send(click(expired, 0), 422);
}

async function checkCoordinates(submit, send) {
  const long = await submit({
    interactive: true,
    offset: 1,
    html: `<!doctype html>
    <style>
    body { margin:0; padding-top:480px; height:600px;
      background:repeating-linear-gradient(45deg,black 0 2px,white 2px 4px) }
    details { background:white; position:absolute; top:620px; left:425px; }
    </style>
    <details><summary>Open</summary><a href="/details">Next article</a></details>`,
  });
  assert.ok(long.capture.width < 640);
  const [summary] = long.interaction.targets;
  assert.equal(summary.kind, 'button');
  assert.ok(summary.x > long.capture.width / 2 && summary.y < long.capture.height / 2);
  const expanded = await send(click(long, 0));
  assert.match(expanded.text, /Next article/);
  const next = expanded.interaction.targets.findIndex((point) => point.kind === 'link');
  assert.ok(next >= 0);
  assert.deepEqual(await send(click(expanded, next)), { follow: 'https://page.invalid/details' });
}

async function checkReplaced(submit, send) {
  const moved = await submit({
    ...control,
    html: `<button>Inspect</button>
      <script>
      document.querySelector('button').addEventListener('pointermove',event=>{
        event.target.outerHTML="<form><button>Send</button></form>";
      });
      </script>`,
  });
  await send(click(moved, 0), 422);
  const changed = await submit({
    ...control,
    html: `<a href="/first">First</a> <a href="/second">Second</a>
      <script>
      document.querySelector('a').addEventListener('click', event=>{
        event.target.href="/second";
      });
      </script>`,
  });
  assert.equal(changed.links.length, 2);
  await send(click(changed, 0), 422);
  await send(click(changed, 0), 422);
}

async function checkInline(submit, send) {
  const handler = "document.querySelector('output').textContent = 'Pressed'";
  const hash = createHash('sha256').update(handler).digest('base64');
  const document = {
    html: `<p>Select</p><button onclick="${handler}">Choose</button>
      <output>Ready</output><img src="/absent" onerror="document.body.append('Unexpected')">`,
    scripts: true,
    interactive: true,
    clickHashes: [hash],
  };
  const page = await submit(document);
  assert.doesNotMatch(page.text, /Unexpected/);
  const after = await send(click(page, 0));
  assert.match(after.text, /Pressed/);
  assert.doesNotMatch(after.text, /Unexpected/);
  await send({ release: after.interaction.handle });
  for (const blocked of [
    { policy: "script-src 'none'" },
    { policy: "script-src-attr 'none'" },
    { clickHashes: [] },
  ]) {
    const before = await submit({ ...document, ...blocked });
    const result = await send(click(before, 0));
    assert.doesNotMatch(result.text, /Pressed|Unexpected/);
    await send({ release: result.interaction.handle });
  }
  await submit({ ...document, scripts: false }, 400);
  await submit({ ...document, interactive: false }, 400);
  await submit({ ...document, clickHashes: [hash + " 'unsafe-inline'"] }, 400);
  await submit({ ...document, clickHashes: Array(33).fill(hash) }, 400);
  await submit({ ...document, clickHashes: hash }, 400);
}
