import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { connect, type TLSSocket } from 'node:tls';
import { promisify } from 'node:util';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AdminTransport, CaddyProxy } from '../proxy/caddy.js';
import { generateCaddyfile, type ICaddyfileSettings } from '../proxy/caddyfile.js';
import type { ProxySite } from '../proxy/port.js';

/**
 * The generated configuration against the pinned proxy image. Opt in with
 * PERSONAL_AGENT_HOST_LIVE_PROXY=1. It runs `caddy validate` on the configuration, starts the proxy
 * with a Unix admin socket, loads configurations through it, and holds a WebSocket open across a
 * reload. Its containers, network and volume carry a random name and are removed. Both images are pinned
 * by digest and have to be on the engine already. Run it once; it is not part of CI.
 */
const LIVE = process.env.PERSONAL_AGENT_HOST_LIVE_PROXY === '1';
const IMAGE = readFileSync(
  new URL('../../../../docker/personal-agent-host/caddy.image', import.meta.url),
  'utf8',
).trim();
const run = promisify(execFile);
const NAME = `pah-live-proxy-${randomBytes(3).toString('hex')}`;
/** The base image of the control plane. */
const NODE_IMAGE =
  'node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb';
const SETTINGS: ICaddyfileSettings = {
  tls: { mode: 'internal' },
  adminListen: '/run/caddy/admin.sock',
};

async function docker(...args: string[]): Promise<string> {
  const { stdout } = await run('docker', args);
  return stdout;
}

interface IContainer {
  /** Rejects when the container ends, with what it printed as the cause. */
  ended: Promise<never>;
  /** Settles once the container has printed `line`. */
  printed(line: string): Promise<void>;
}

/** Runs a container in the foreground of a child process, so the end of one is the end of both. */
function start(name: string, ...args: string[]): IContainer {
  const child = spawn('docker', ['run', '--name', name, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
  }
  const ended = new Promise<never>((_, reject) => {
    child.once('error', reject);
    child.once('close', (code) => reject(new Error(`${name} ended with ${code}:\n${output}`)));
  });
  return {
    ended,
    printed: (line) =>
      new Promise((resolve) => {
        const look = (): void => {
          if (output.includes(line)) resolve();
        };
        child.stdout.on('data', look);
        look();
      }),
  };
}

/** Every container a test started: a wait on one of them is over as soon as any has ended. */
let anyEnded: Promise<never>;
const whileUp = <T>(wait: Promise<T>): Promise<T> => Promise.race([wait, anyEnded]);

/**
 * A stand-in unit in a container of its own, on the same user network as the proxy: port 7360
 * answers GET with its label, the Host it saw and the path; port 7361 does the same and also echoes
 * every byte of an upgraded connection.
 */
const UPSTREAM_SCRIPT = `
const http = require('node:http');
for (const [port, label] of [[7360, 'gui'], [7361, 'ws']]) {
  const server = http.createServer((req, res) => {
    res.end(label + ' host=' + req.headers.host + ' path=' + req.url);
  });
  server.on('upgrade', (req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: echo\\r\\n\\r\\n');
    socket.on('data', (chunk) => socket.write(chunk));
    socket.on('error', () => undefined);
  });
  server.listen(port, '0.0.0.0', () => console.log('listening on ' + port));
}`;

/** Sends one request shaped like the control plane's, asking until the admin socket accepts it. */
const LOAD_SCRIPT = `
const { request } = require('node:http');
const body = process.argv[1];
const load = () => {
  const req = request({ socketPath: '/run/caddy/admin.sock', method: 'POST', path: '/load',
    headers: { 'Content-Type': 'text/caddyfile', 'Content-Length': Buffer.byteLength(body) } },
    (res) => { res.resume(); res.on('end', () => console.log('status', res.statusCode)); });
  req.on('error', (error) => {
    if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') load();
    else console.log('error', error.message);
  });
  req.end(body);
};
load();`;

/** The port on this machine that the engine chose for the proxy's 443. */
let httpsPort: number;

function tlsConnect(servername: string): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: '127.0.0.1',
      port: httpsPort,
      servername,
      rejectUnauthorized: false,
    });
    socket.once('secureConnect', () => resolve(socket));
    socket.once('error', reject);
  });
}

/** What the connection says up to `until`; fails when it closes first. */
function read(socket: TLSSocket, until: RegExp): Promise<string> {
  return new Promise((resolve, reject) => {
    let said = '';
    const onData = (chunk: Buffer): void => {
      said += chunk.toString('utf8');
      if (until.test(said)) finish();
    };
    const onClose = (): void => finish(new Error(`connection closed before ${until}: ${said}`));
    function finish(error?: Error): void {
      socket.off('data', onData);
      socket.off('close', onClose);
      if (error) reject(error);
      else resolve(said);
    }
    socket.on('data', onData);
    socket.on('close', onClose);
    if (socket.destroyed) onClose();
  });
}

async function get(host: string, path: string): Promise<string> {
  const socket = await whileUp(tlsConnect(host));
  socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
  return whileUp(text(socket));
}

/** A WebSocket-like connection through the proxy to the stand-in's echo. */
async function openEcho(host: string): Promise<TLSSocket> {
  const socket = await whileUp(tlsConnect(host));
  socket.write(
    `GET /ws/ HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n`,
  );
  await whileUp(read(socket, /101 Switching Protocols/u));
  return socket;
}

async function echo(socket: TLSSocket, said: string): Promise<void> {
  socket.write(said);
  await whileUp(read(socket, new RegExp(said, 'u')));
}

type Handshake = 'accepted' | 'refused' | 'no answer';

/** Only the proxy's own TLS alert is a refusal: a connection that breaks says nothing of the name. */
async function handshake(servername: string): Promise<Handshake> {
  try {
    (await tlsConnect(servername)).destroy();
    return 'accepted';
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code !== undefined && /^ERR_SSL_.*ALERT/u.test(code) ? 'refused' : 'no answer';
  }
}

/**
 * Asks until the proxy gives this answer for the name. Certificates are issued and dropped behind a
 * load that has already returned; the answer then stays until the next load, so none is missed.
 */
async function untilHandshake(servername: string, answer: Handshake): Promise<void> {
  while ((await whileUp(handshake(servername))) !== answer);
}

describe.skipIf(!LIVE)('the generated proxy configuration against the pinned image', () => {
  // The directory is bind-mounted into the proxy container, so on an engine inside a VM it must be
  // one the VM shares: PERSONAL_AGENT_HOST_LIVE_DIR names it.
  let root: string;
  const log: string[] = [];

  beforeAll(async () => {
    root = await mkdtemp(join(process.env.PERSONAL_AGENT_HOST_LIVE_DIR ?? '/tmp', 'pah-proxy-'));
    for (const image of [IMAGE, NODE_IMAGE]) {
      await docker('image', 'inspect', image).catch((error: unknown) => {
        throw new Error(`Get the image first: docker pull ${image}`, { cause: error });
      });
    }
  });

  afterAll(async () => {
    await docker('rm', '-f', '-v', NAME, `${NAME}-up`, `${NAME}-load`).catch(() => undefined);
    await docker('volume', 'rm', `${NAME}-run`).catch(() => undefined);
    await docker('network', 'rm', `${NAME}-net`).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
    process.stdout.write(`proxy live results:\n${log.join('\n')}\n`);
  });

  it('validates every kind of site with the proxy’s own validator', async () => {
    await mkdir(join(root, 'validate'), { recursive: true });
    const sites: ProxySite[] = [
      {
        kind: 'active',
        hostname: 'alice.agents.example.test',
        guiUpstream: '10.200.0.2:7360',
        wsUpstream: '10.200.0.2:7361',
      },
      { kind: 'suspended', hostname: 'bob.agents.example.test' },
      { kind: 'unavailable', hostname: 'carol.agents.example.test' },
    ];
    for (const [name, settings] of [
      ['internal', SETTINGS],
      ['acme', { ...SETTINGS, tls: { mode: 'acme', email: 'ops@example.test' } }],
      ['ports', { ...SETTINGS, httpPort: 8080, httpsPort: 8443 }],
      ['empty', SETTINGS],
    ] as const) {
      const file = join(root, 'validate', `${name}.Caddyfile`);
      await writeFile(file, generateCaddyfile(name === 'empty' ? [] : sites, settings));
      const { stdout, stderr } = await run('docker', [
        'run',
        '--rm',
        '-v',
        `${file}:/etc/caddy/Caddyfile:ro`,
        IMAGE,
        'caddy',
        'validate',
        '--config',
        '/etc/caddy/Caddyfile',
        '--adapter',
        'caddyfile',
      ]);
      expect(`${stdout}${stderr}`).toContain('Valid configuration');
      log.push(`validate ${name}: Valid configuration`);
    }
  });

  it('loads through the admin socket, answers known names, refuses unknown ones, and keeps a WebSocket across reloads', async () => {
    await docker('network', 'create', `${NAME}-net`);
    const upstream = start(
      `${NAME}-up`,
      '--network',
      `${NAME}-net`,
      NODE_IMAGE,
      'node',
      '-e',
      UPSTREAM_SCRIPT,
    );
    anyEnded = upstream.ended;
    anyEnded.catch(() => undefined);
    await whileUp(Promise.all([7360, 7361].map((p) => upstream.printed(`listening on ${p}`))));
    const unitAddress = (
      await docker(
        'inspect',
        '-f',
        `{{(index .NetworkSettings.Networks "${NAME}-net").IPAddress}}`,
        `${NAME}-up`,
      )
    ).trim();
    expect(unitAddress).toMatch(/^\d+\.\d+\.\d+\.\d+$/u);
    await mkdir(join(root, 'etc'), { recursive: true });
    const configPath = join(root, 'etc', 'Caddyfile');
    await writeFile(configPath, generateCaddyfile([], SETTINGS));

    const caddy = start(
      NAME,
      '--network',
      `${NAME}-net`,
      '-v',
      `${NAME}-run:/run/caddy`,
      '-v',
      `${join(root, 'etc')}:/etc/caddy`,
      '-p',
      '127.0.0.1::443',
      IMAGE,
      'caddy',
      'run',
      '--config',
      '/etc/caddy/Caddyfile',
      '--adapter',
      'caddyfile',
    );
    anyEnded = Promise.race([upstream.ended, caddy.ended]);
    anyEnded.catch(() => undefined);
    // The socket lives in a named volume, as it will in the compose file: an engine inside a VM
    // cannot chmod a socket on a shared directory. The proxy's own reload command is the client,
    // and a throwaway container sends one request shaped like the control plane's.
    const probe = await whileUp(
      docker(
        'run',
        '--name',
        `${NAME}-load`,
        '-v',
        `${NAME}-run:/run/caddy`,
        NODE_IMAGE,
        'node',
        '-e',
        LOAD_SCRIPT,
        generateCaddyfile([], SETTINGS),
      ),
    );
    log.push(`node http POST /load over the unix admin socket: ${probe.trim()}`);
    expect(probe).toContain('status 200');
    httpsPort = Number((await docker('port', NAME, '443/tcp')).trim().split(':').at(-1));
    let corrupt = false;
    const reload: AdminTransport = async (config) => {
      const command =
        'caddy reload --config - --adapter caddyfile --address unix//run/caddy/admin.sock';
      const loading = run('docker', ['exec', '-i', NAME, ...command.split(' ')]);
      loading.child.stdin?.end(config);
      return loading.then(
        ({ stdout }) => ({ status: 200, body: stdout }),
        (error: Error) => ({ status: 500, body: error.message }),
      );
    };
    // One load can be made to carry text the proxy cannot adapt, to see the rollback.
    const transport: AdminTransport = (config) => {
      if (!corrupt) return reload(config);
      corrupt = false;
      return reload('not a caddyfile {{{');
    };
    const proxy = new CaddyProxy({ configPath, settings: SETTINGS, transport });

    const alice = (extra: Partial<ProxySite> = {}): ProxySite =>
      ({
        kind: 'active',
        hostname: 'alice.agents.example.test',
        guiUpstream: `${unitAddress}:7360`,
        wsUpstream: `${unitAddress}:7361`,
        ...extra,
      }) as ProxySite;
    const bob: ProxySite = { kind: 'suspended', hostname: 'bob.agents.example.test' };
    const dave = (): ProxySite => ({
      ...alice(),
      hostname: 'dave.agents.example.test',
    });

    const applied = await proxy.apply([alice(), bob]);
    expect(applied.hash).toMatch(/^[0-9a-f]{16}$/u);
    log.push(`first load ok, hash ${applied.hash}`);

    // Issuance is per listed hostname: a listed name is served, an unlisted one fails the handshake.
    await untilHandshake('alice.agents.example.test', 'accepted');
    await untilHandshake('bob.agents.example.test', 'accepted');
    expect(await get('alice.agents.example.test', '/')).toContain(
      'gui host=alice.agents.example.test path=/',
    );
    expect(await get('alice.agents.example.test', '/ws/x')).toContain(
      'ws host=alice.agents.example.test path=/x',
    );
    expect(await get('bob.agents.example.test', '/')).toContain('503');
    expect(await whileUp(handshake('unknown.agents.example.test'))).toBe('refused');
    log.push(
      'known names answer (gui, ws path stripped, 503); unknown name fails the TLS handshake',
    );

    // A WebSocket opened now must survive a reload that adds another account.
    const socket = await openEcho('alice.agents.example.test');
    await echo(socket, 'before');
    const reloaded = await proxy.apply([alice(), bob, dave()]);
    expect(reloaded.hash).not.toBe(applied.hash);
    await untilHandshake('dave.agents.example.test', 'accepted');
    await echo(socket, 'after-reload');
    log.push('a WebSocket opened before a reload still echoes after it');
    socket.destroy();

    // A deleted account's name becomes unknown.
    await proxy.apply([alice(), dave()]);
    await untilHandshake('bob.agents.example.test', 'refused');
    expect(await get('dave.agents.example.test', '/')).toContain('gui host=');
    log.push('a deleted name fails the TLS handshake');

    // A configuration the proxy refuses is rolled back and the last good one keeps serving.
    const before = await readFile(configPath, 'utf8');
    corrupt = true;
    await expect(proxy.apply([alice(), dave(), bob])).rejects.toThrow(/previous one is kept/u);
    expect(await readFile(configPath, 'utf8')).toBe(before);
    expect(await get('alice.agents.example.test', '/')).toContain('gui host=');
    log.push('a refused configuration leaves the previous file and the proxy serving');
    // Negative control, recorded and not asserted: with no delay on stream close, what a reload does
    // to a live WebSocket on this proxy version.
    const control = new CaddyProxy({
      configPath,
      settings: { ...SETTINGS, streamCloseDelaySeconds: 0 },
      transport,
    });
    await control.apply([alice()]);
    await untilHandshake('dave.agents.example.test', 'refused');
    const held = await openEcho('alice.agents.example.test');
    await control.apply([alice(), dave()]);
    await untilHandshake('dave.agents.example.test', 'accepted');
    const survived = await echo(held, 'control').then(
      () => true,
      () => false,
    );
    held.destroy();
    log.push(
      `control with stream_close_delay 0: WebSocket still echoes after a reload: ${survived}`,
    );
    const status = await docker('inspect', '-f', '{{.State.Status}}', NAME);
    expect(status.trim()).toBe('running');
  });
});
