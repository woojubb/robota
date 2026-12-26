// A stand-in registry for one scope. It answers every request the way the public registry does, and
// adds the packed tarballs of a directory as the newest version of their packages. Nothing is
// published anywhere: this is what the registry will answer once those tarballs are published.
//
// Usage: node cutover-registry.mjs <tarball directory> <port file> [port]
// Give the port when a lockfile already names one (a restart must answer on the same address).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const [directory, portFile, fixedPort] = process.argv.slice(2);
const upstream = 'https://registry.npmjs.org';
const local = new Map();
for (const file of readdirSync(directory).filter((name) => name.endsWith('.tgz'))) {
  const path = join(directory, file);
  const bytes = readFileSync(path);
  const manifest = JSON.parse(
    execFileSync('tar', ['-xzOf', path, 'package/package.json'], { encoding: 'utf8' }),
  );
  local.set(manifest.name, {
    file,
    bytes,
    manifest,
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
    shasum: createHash('sha1').update(bytes).digest('hex'),
  });
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const origin = `http://127.0.0.1:${server.address().port}`;
    if (url.pathname.startsWith('/-/local/')) {
      const entry = [...local.values()].find((item) => `/-/local/${item.file}` === url.pathname);
      if (!entry) return void response.writeHead(404).end();
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      return void response.end(entry.bytes);
    }
    const name = decodeURIComponent(url.pathname.slice(1));
    const entry = local.get(name);
    const answer = await fetch(upstream + url.pathname + url.search, {
      headers: entry ? { accept: 'application/json' } : { accept: request.headers.accept ?? '*/*' },
    });
    if (!entry) {
      response.writeHead(answer.status, {
        'content-type': answer.headers.get('content-type') ?? 'application/json',
      });
      return void response.end(Buffer.from(await answer.arrayBuffer()));
    }
    const packument = await answer.json();
    const { version } = entry.manifest;
    if (packument.versions[version]) throw new Error(`${name}@${version} is already published`);
    packument.versions[version] = {
      ...entry.manifest,
      _id: `${name}@${version}`,
      dist: {
        tarball: `${origin}/-/local/${entry.file}`,
        integrity: entry.integrity,
        shasum: entry.shasum,
      },
    };
    packument['dist-tags'].latest = version;
    packument.time = { ...packument.time, [version]: '2026-12-01T00:00:00.000Z' };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(packument));
  } catch (error) {
    console.error(String(error));
    response.writeHead(500).end(String(error));
  }
});
server.listen(fixedPort ? Number(fixedPort) : 0, '127.0.0.1', () => {
  writeFileSync(portFile, String(server.address().port));
  console.log(`serving ${[...local.keys()].join(', ')} on ${server.address().port}`);
});
