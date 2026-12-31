// Exercise the exact pipe contract of a disposable renderer without opening a web page.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('./server.mjs', import.meta.url));
const child = spawn(process.execPath, [server], {
  env: { ...process.env, ROBOTA_RENDERER_STDIO: '1' },
  timeout: 10_000,
});
const closed = once(child, 'close');
const body = JSON.stringify({ release: 'a'.repeat(64) });
const request = [
  'POST /render HTTP/1.1',
  'Host: renderer.internal',
  'Content-Type: application/json',
  'Content-Length: ' + Buffer.byteLength(body),
  '',
  body,
].join('\r\n');

let received = '';
child.stdout.setEncoding('utf8');
child.stdin.write(request);
for await (const chunk of child.stdout) {
  const count = received.split('{}').length;
  received += chunk;
  if (received.split('{}').length === count) continue;
  if (count === 1) child.stdin.write(request);
  else child.stdin.end();
}
assert.deepEqual(await closed, [0, null]);
assert.match(received, /^HTTP\/1\.1 200 OK/);
assert.equal(received.match(/HTTP\/1\.1 200 OK/g)?.length, 2);
assert.equal(received.match(/\{\}/g)?.length, 2);
