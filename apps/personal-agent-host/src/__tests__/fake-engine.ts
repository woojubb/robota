import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { encodeEntry, type ITarHeader, readTar, TAR_TRAILER } from '../archive/tar.js';
import { cidrsOverlap } from '../runtime/container/names.js';
import { tempDir } from './harness.js';

interface IHostConfigBody {
  NetworkMode?: string;
  Runtime?: string;
  Mounts?: Array<{ Type?: string; Source?: string; Target?: string; ReadOnly?: boolean }>;
  [key: string]: unknown;
}

/** The parts of a create request the fake engine reads; everything else is carried untouched. */
export interface IEngineBody {
  Name?: string;
  Image?: string;
  Env?: string[];
  Entrypoint?: string[];
  Labels?: Record<string, string>;
  IPAM?: { Config?: Array<{ Subnet?: string; Gateway?: string }> };
  HostConfig?: IHostConfigBody;
  [key: string]: unknown;
}

type Json = IEngineBody;

interface IFakeVolume {
  Name: string;
  Labels: Record<string, string>;
  files: Map<string, string>;
  /** Symbolic links: path to target. */
  links: Map<string, string>;
}

interface IFakeNetwork {
  Id: string;
  Name: string;
  Labels: Record<string, string>;
  subnet: string;
  body: Json;
}

interface IFakeContainer {
  Id: string;
  name: string;
  body: Json;
  running: boolean;
  exitCode: number;
  polls: number;
  output: string;
}

interface IFakeExec {
  container: IFakeContainer;
  started: boolean;
  polls: number;
}

export interface IRecordedRequest {
  method: string;
  path: string;
  body: Json | undefined;
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const ACCESS_CODE_PATH = '/state/server-access-code';

/**
 * A small engine behind a Unix socket: just the calls the container backend makes, with state held
 * in memory, every request recorded, and failures that can be injected per call.
 */
export class FakeEngine {
  readonly requests: IRecordedRequest[] = [];
  private readonly volumes = new Map<string, IFakeVolume>();
  private readonly networks = new Map<string, IFakeNetwork>();
  private readonly containers = new Map<string, IFakeContainer>();
  private readonly execs = new Map<string, IFakeExec>();
  private readonly failures: Array<{ match: RegExp; status: number; message: string }> = [];
  private server!: Server;
  socketPath!: string;
  apiVersion = '1.52';
  minApiVersion = '1.24';
  /** Rules last applied by the guard helper; undefined while no table exists. */
  guardRules: string | undefined;
  /** Makes the apply helper exit with this code and the message as its output. */
  guardApplyFailure: { code: number; output: string } | undefined;
  /** Routes of the engine host as `/proc/net/route` shows them; the default route is always there. */
  hostRoutes: Array<{ iface: string; cidr: string }> = [];
  /** Reading the routes fails with this exit code. */
  routesFailure: number | undefined;
  /** The kernel release the engine host reports, and that a container on the default runtime sees. */
  kernelVersion = '6.8.0-host';
  /** The one hardware-virtualized runtime this engine has installed; creating under another fails. */
  vmRuntimeName: string | undefined;
  /** The kernel release a guest under the vm runtime reports. */
  guestKernel = '6.1.0-guest';
  /** Reading the kernel release fails with this exit code. */
  osreleaseFailure: number | undefined;
  /** How many times a helper has read the kernel release. */
  osreleaseReads = 0;
  /** The resolvers each resolver-writing helper was given, in order. */
  resolverWrites: string[][] = [];
  /** The resolver-writing helper exits with this code. */
  resolverWriteFailure: number | undefined;
  /** What the engine reports as the resolver volume's path; a test may break it. */
  mountpointOf: (name: string) => string | undefined = (name) =>
    `/var/lib/docker/volumes/${name}/_data`;
  resolvConf = 'nameserver 192.0.2.53\nnameserver 127.0.0.11\nnameserver 192.0.2.54\n';
  /** Polls of a started unit's inspect before it reports healthy; Infinity never. */
  healthyAfterPolls = 1;
  /** Starting a unit leaves it exited with this code when set. */
  startExit: number | undefined;
  /** Exit code and running polls of a detached command after starting it. */
  execExit = 0;
  execRunningPolls = 0;
  /** Images the engine knows by name; empty accepts any. */
  images = new Set<string>();
  /** Retaining references the control plane has put on images, as `repo:tag`. */
  retained = new Set<string>();
  /** The id each image name currently resolves to; a name not listed gets a derived one. */
  imageIds = new Map<string, string>();
  /** The headers of the last archive extracted into a container, as the engine received them. */
  lastPut: ITarHeader[] = [];
  /** The `path` query of every archive call, in order. */
  archivePaths: string[] = [];

  /** The id a name resolves to. */
  imageIdOf(name: string): string {
    return this.imageIds.get(name) ?? `sha256:${createHash('sha256').update(name).digest('hex')}`;
  }

  async listen(): Promise<void> {
    const dir = await tempDir();
    this.socketPath = `${dir}/engine.sock`;
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server.listen(this.socketPath, resolve));
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  get endpoint(): string {
    return `unix://${this.socketPath}`;
  }

  /** The next call matching `METHOD /path` (container ids shown as names, `name=` for a create) fails once. */
  failNext(match: RegExp, status = 500, message = 'injected engine failure'): void {
    this.failures.push({ match, status, message });
  }

  hasObjects(): boolean {
    return this.volumes.size + this.networks.size + this.containers.size > 0;
  }

  containerNames(): string[] {
    return [...this.containers.values()].map((c) => c.name);
  }

  volumeNames(): string[] {
    return [...this.volumes.keys()];
  }

  networkNames(): string[] {
    return [...this.networks.keys()];
  }

  container(name: string): Json | undefined {
    return this.find(name)?.body;
  }

  network(name: string): Json | undefined {
    return this.networks.get(name)?.body;
  }

  volume(name: string): Json | undefined {
    return this.volumes.get(name)?.Labels;
  }

  /** Files in a volume, as a test sees what the unit would. */
  volumeFiles(name: string): Map<string, string> | undefined {
    return this.volumes.get(name)?.files;
  }

  volumeLinks(name: string): Map<string, string> | undefined {
    return this.volumes.get(name)?.links;
  }

  /** Every request body, serialized: the text secrets must never appear in outside the unit's environment. */
  recordedBodies(): string {
    return JSON.stringify(this.requests.map((r) => r.body ?? null));
  }

  /** The guard table disappears, as when another firewall manager flushes the ruleset. */
  flushGuard(): void {
    this.guardRules = undefined;
  }

  /** Something else edits the guard table. */
  tamperGuard(): void {
    if (this.guardRules !== undefined) this.guardRules += '\n# edited\n';
  }

  /** A unit exits on its own. */
  crash(name: string, exitCode = 1): void {
    const container = this.find(name);
    if (container) {
      container.running = false;
      container.exitCode = exitCode;
    }
  }

  private find(idOrName: string): IFakeContainer | undefined {
    return (
      this.containers.get(idOrName) ??
      [...this.containers.values()].find((c) => c.name === idOrName || c.Id.startsWith(idOrName))
    );
  }

  private labelFilter(url: URL): Array<[string, string]> {
    const raw = url.searchParams.get('filters');
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { label?: string[] };
    return (parsed.label ?? []).map((entry) => {
      const [key, ...rest] = entry.split('=');
      return [key, rest.join('=')];
    });
  }

  private matches(labels: Record<string, string>, filter: Array<[string, string]>): boolean {
    return filter.every(([key, value]) => labels[key] === value);
  }

  private async rawBody(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  private async body(req: IncomingMessage): Promise<Json | undefined> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    return text === '' ? undefined : (JSON.parse(text) as Json);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://engine');
    const method = req.method ?? 'GET';
    const path = url.pathname.replace(/^\/v\d+\.\d+/u, '');
    const isTar = (req.headers['content-type'] ?? '').startsWith('application/x-tar');
    const raw = isTar ? await this.rawBody(req) : undefined;
    const body = isTar ? undefined : await this.body(req);
    this.requests.push({ method, path, body });
    const send = (status: number, payload?: unknown, raw = false): void => {
      if (Buffer.isBuffer(payload)) {
        res.writeHead(status, { 'content-type': 'application/x-tar' });
        res.end(payload);
        return;
      }
      res.writeHead(status, { 'content-type': raw ? 'text/plain' : 'application/json' });
      res.end(payload === undefined ? '' : raw ? String(payload) : JSON.stringify(payload));
    };
    try {
      // Failures match on names, not engine ids, so a test can aim at one unit's container.
      const named = path.replace(/\/containers\/([0-9a-f]{64})/u, (whole, id: string) =>
        this.containers.has(id) ? `/containers/${this.containers.get(id)?.name}` : whole,
      );
      const queryName = url.searchParams.get('name');
      const label = `${method} ${named}${queryName ? ` name=${queryName}` : ''}`;
      const failure = this.failures.findIndex((f) => f.match.test(label));
      if (failure >= 0) {
        const [hit] = this.failures.splice(failure, 1);
        throw new Refusal(hit.status, hit.message);
      }
      await this.route(method, path, url, body, send, raw);
    } catch (error) {
      if (error instanceof Refusal) send(error.status, { message: error.message });
      else send(500, { message: error instanceof Error ? error.message : String(error) });
    }
  }

  private async route(
    method: string,
    path: string,
    url: URL,
    body: Json | undefined,
    send: (status: number, payload?: unknown, raw?: boolean) => void,
    upload?: Buffer,
  ): Promise<void> {
    const is = (m: string, pattern: RegExp): RegExpExecArray | null =>
      method === m ? pattern.exec(path) : null;
    let match: RegExpExecArray | null;

    if (is('GET', /^\/info$/u)) return send(200, { KernelVersion: this.kernelVersion });

    if (is('GET', /^\/version$/u)) {
      return send(200, { ApiVersion: this.apiVersion, MinAPIVersion: this.minApiVersion });
    }

    // ---- images ----
    if ((match = is('GET', /^\/images\/(.+)\/json$/u))) {
      const name = decodeURIComponent(match[1]);
      if (this.images.size > 0 && !this.images.has(name)) {
        throw new Refusal(404, `No such image: ${name}`);
      }
      return send(200, { Id: this.imageIdOf(name) });
    }

    if ((match = is('POST', /^\/images\/(.+)\/tag$/u))) {
      const id = decodeURIComponent(match[1]);
      if (
        this.images.size > 0 &&
        !this.images.has(id) &&
        ![...this.images].some((n) => this.imageIdOf(n) === id)
      ) {
        throw new Refusal(404, `No such image: ${id}`);
      }
      this.retained.add(`${url.searchParams.get('repo')}:${url.searchParams.get('tag')}`);
      return send(201);
    }
    if ((match = is('DELETE', /^\/images\/(.+)$/u))) {
      const name = decodeURIComponent(match[1]);
      if (!this.retained.delete(name)) throw new Refusal(404, `No such image: ${name}`);
      return send(200, []);
    }

    // ---- volumes ----
    if (is('POST', /^\/volumes\/create$/u)) {
      const name = String(body?.Name);
      const volume = this.volumes.get(name) ?? {
        Name: name,
        Labels: (body?.Labels ?? {}) as Record<string, string>,
        files: new Map<string, string>(),
        links: new Map<string, string>(),
      };
      this.volumes.set(name, volume);
      return send(201, { Name: volume.Name, Labels: volume.Labels });
    }
    if ((match = is('GET', /^\/volumes\/([^/]+)$/u))) {
      const volume = this.volumes.get(match[1]);
      if (!volume) throw new Refusal(404, `get ${match[1]}: no such volume`);
      const Mountpoint = this.mountpointOf(volume.Name);
      return send(200, {
        Name: volume.Name,
        Labels: volume.Labels,
        ...(Mountpoint !== undefined ? { Mountpoint } : {}),
      });
    }
    if (is('GET', /^\/volumes$/u)) {
      const filter = this.labelFilter(url);
      const Volumes = [...this.volumes.values()]
        .filter((v) => this.matches(v.Labels, filter))
        .map((v) => ({ Name: v.Name, Labels: v.Labels }));
      return send(200, { Volumes: Volumes.length > 0 ? Volumes : null });
    }
    if ((match = is('DELETE', /^\/volumes\/([^/]+)$/u))) {
      if (!this.volumes.has(match[1])) throw new Refusal(404, `get ${match[1]}: no such volume`);
      const inUse = [...this.containers.values()].some((c) =>
        JSON.stringify(c.body).includes(`"Source":"${match?.[1]}"`),
      );
      if (inUse) throw new Refusal(409, 'volume is in use');
      this.volumes.delete(match[1]);
      return send(204);
    }

    // ---- networks ----
    if (is('POST', /^\/networks\/create$/u)) {
      const name = String(body?.Name);
      if (this.networks.has(name))
        throw new Refusal(409, `network with name ${name} already exists`);
      const subnet = String(body?.IPAM?.Config?.[0]?.Subnet);
      for (const other of this.networks.values()) {
        if (cidrsOverlap(other.subnet, subnet)) {
          throw new Refusal(
            403,
            'invalid pool request: Pool overlaps with other one on this address space',
          );
        }
      }
      const network = {
        Id: randomBytes(16).toString('hex'),
        Name: name,
        Labels: (body?.Labels ?? {}) as Record<string, string>,
        subnet,
        body: body ?? {},
      };
      this.networks.set(name, network);
      return send(201, { Id: network.Id });
    }
    if ((match = is('GET', /^\/networks\/([^/]+)$/u))) {
      const network = this.networks.get(match[1]);
      if (!network) throw new Refusal(404, `network ${match[1]} not found`);
      return send(200, this.networkView(network));
    }
    if (is('GET', /^\/networks$/u)) {
      const filter = this.labelFilter(url);
      return send(
        200,
        [...this.networks.values()]
          .filter((n) => this.matches(n.Labels, filter))
          .map((n) => this.networkView(n)),
      );
    }
    if ((match = is('DELETE', /^\/networks\/([^/]+)$/u))) {
      const network = this.networks.get(match[1]);
      if (!network) throw new Refusal(404, `network ${match[1]} not found`);
      const active = [...this.containers.values()].some(
        (c) => c.body.HostConfig?.NetworkMode === network.Name,
      );
      if (active) throw new Refusal(403, 'network has active endpoints');
      this.networks.delete(match[1]);
      return send(204);
    }

    // ---- containers ----
    if (is('POST', /^\/containers\/create$/u)) {
      const name = url.searchParams.get('name') ?? `anon-${randomBytes(4).toString('hex')}`;
      if (this.find(name))
        throw new Refusal(409, `Conflict. The container name "${name}" is already in use`);
      const runtime = body?.HostConfig?.Runtime;
      if (runtime !== undefined && runtime !== this.vmRuntimeName) {
        throw new Refusal(400, `unknown or invalid runtime name: ${runtime}`);
      }
      const image = String(body?.Image);
      const known =
        this.images.has(image) || [...this.images].some((n) => this.imageIdOf(n) === image);
      if (this.images.size > 0 && !known) throw new Refusal(404, `No such image: ${image}`);
      const container: IFakeContainer = {
        Id: randomBytes(32).toString('hex'),
        name,
        body: body ?? {},
        running: false,
        exitCode: 0,
        polls: 0,
        output: '',
      };
      this.containers.set(container.Id, container);
      return send(201, { Id: container.Id });
    }
    if ((match = is('POST', /^\/containers\/([^/]+)\/start$/u))) {
      const container = this.need(match[1]);
      this.startContainer(container);
      return send(204);
    }
    if ((match = is('POST', /^\/containers\/([^/]+)\/stop$/u))) {
      const container = this.need(match[1]);
      if (!container.running) return send(304);
      container.running = false;
      return send(204);
    }
    if ((match = is('POST', /^\/containers\/([^/]+)\/wait$/u))) {
      const container = this.need(match[1]);
      return send(200, { StatusCode: container.exitCode });
    }
    if ((match = is('GET', /^\/containers\/([^/]+)\/logs$/u))) {
      return send(200, this.need(match[1]).output, true);
    }
    if ((match = is('GET', /^\/containers\/([^/]+)\/json$/u))) {
      return send(200, this.containerView(this.need(match[1])));
    }
    if ((match = is('POST', /^\/containers\/([^/]+)\/exec$/u))) {
      const container = this.need(match[1]);
      if (!container.running) throw new Refusal(409, 'container is not running');
      if (!Array.isArray(body?.Cmd) || body.Cmd.length === 0) throw new Refusal(400, 'no command');
      const id = randomBytes(32).toString('hex');
      this.execs.set(id, { container, started: false, polls: 0 });
      return send(201, { Id: id });
    }
    if ((match = is('POST', /^\/exec\/([^/]+)\/start$/u))) {
      const exec = this.execs.get(match[1]);
      if (!exec) throw new Refusal(404, 'no such exec');
      if (exec.started || !exec.container.running) throw new Refusal(409, 'exec cannot start');
      if (body?.Detach !== true) throw new Refusal(501, 'fake exec only supports detached mode');
      exec.started = true;
      return send(200);
    }
    if ((match = is('GET', /^\/exec\/([^/]+)\/json$/u))) {
      const exec = this.execs.get(match[1]);
      if (!exec) throw new Refusal(404, 'no such exec');
      if (!exec.started) return send(200, { Running: false, ExitCode: null });
      if (!exec.container.running) return send(200, { Running: false, ExitCode: 137 });
      if (exec.polls++ < this.execRunningPolls) {
        return send(200, { Running: true, ExitCode: null });
      }
      return send(200, { Running: false, ExitCode: this.execExit });
    }
    if ((match = is('DELETE', /^\/containers\/([^/]+)$/u))) {
      const container = this.need(match[1]);
      this.containers.delete(container.Id);
      for (const [id, exec] of this.execs) {
        if (exec.container === container) this.execs.delete(id);
      }
      return send(204);
    }
    if ((match = is('GET', /^\/containers\/([^/]+)\/archive$/u))) {
      const container = this.need(match[1]);
      const volume = this.archiveVolume(container, url.searchParams.get('path') ?? '', false);
      {
        const entries: Buffer[] = [
          encodeEntry({
            path: './',
            kind: 'dir',
            flag: '5',
            mode: 0o700,
            uid: 1000,
            gid: 1000,
            size: 0,
            mtime: 0,
            linkname: '',
          }),
        ];
        const made = new Set<string>();
        const paths = [...volume.files.keys(), ...volume.links.keys()].sort();
        for (const file of paths) {
          const parts = file.split('/');
          for (let depth = 1; depth < parts.length; depth += 1) {
            const dir = parts.slice(0, depth).join('/');
            if (made.has(dir)) continue;
            made.add(dir);
            entries.push(
              encodeEntry({
                path: `./${dir}/`,
                kind: 'dir',
                flag: '5',
                mode: 0o755,
                uid: 1000,
                gid: 1000,
                size: 0,
                mtime: 0,
                linkname: '',
              }),
            );
          }
          const link = volume.links.get(file);
          entries.push(
            link !== undefined
              ? encodeEntry({
                  path: `./${file}`,
                  kind: 'symlink',
                  flag: '2',
                  mode: 0o777,
                  uid: 1000,
                  gid: 1000,
                  size: 0,
                  mtime: 0,
                  linkname: link,
                })
              : encodeEntry(
                  {
                    path: `./${file}`,
                    kind: 'file',
                    flag: '0',
                    mode: 0o644,
                    uid: 1000,
                    gid: 1000,
                    size: 0,
                    mtime: 0,
                    linkname: '',
                  },
                  Buffer.from(volume.files.get(file) ?? ''),
                ),
          );
        }
        entries.push(TAR_TRAILER);
        return send(200, Buffer.concat(entries));
      }
    }
    if ((match = is('PUT', /^\/containers\/([^/]+)\/archive$/u))) {
      const container = this.need(match[1]);
      const volume = this.archiveVolume(container, url.searchParams.get('path') ?? '', true);
      this.lastPut = [];
      const incoming = upload ?? Buffer.alloc(0);
      for await (const entry of readTar(
        (async function* () {
          yield incoming;
        })(),
      )) {
        const chunks: Buffer[] = [];
        for await (const chunk of entry.body()) chunks.push(chunk);
        const { header } = entry;
        this.lastPut.push(header);
        const name = header.path.replace(/^\.\//u, '').replace(/\/$/u, '');
        if (name === '' || name === '.') continue;
        if (header.kind === 'file') volume.files.set(name, Buffer.concat(chunks).toString('utf8'));
        else if (header.kind === 'symlink') volume.links.set(name, header.linkname);
      }
      return send(200);
    }
    if (is('GET', /^\/containers\/json$/u)) {
      const filter = this.labelFilter(url);
      const rows = [...this.containers.values()]
        .filter((c) => this.matches((c.body.Labels ?? {}) as Record<string, string>, filter))
        .map((c) => ({ Id: c.Id, Names: [`/${c.name}`], Labels: c.body.Labels ?? {} }));
      return send(200, rows.length > 0 ? rows : null);
    }
    throw new Refusal(404, `page not found: ${method} ${path}`);
  }

  /** The volume behind an archive path, which must be the mount itself (`/.` form for reading). */
  private archiveVolume(container: IFakeContainer, path: string, write: boolean): IFakeVolume {
    this.archivePaths.push(path);
    const mount = container.body.HostConfig?.Mounts?.[0];
    const target = String(mount?.Target);
    if (path !== (write ? target : `${target}/.`)) {
      throw new Refusal(404, `Could not find the file ${path} in container ${container.name}`);
    }
    if (write && mount?.ReadOnly) {
      throw new Refusal(403, 'mounted volume is marked read-only');
    }
    const volume = this.volumes.get(String(mount?.Source));
    if (!volume) throw new Refusal(404, `no such volume: ${String(mount?.Source)}`);
    return volume;
  }

  private need(idOrName: string): IFakeContainer {
    const container = this.find(idOrName);
    if (!container) throw new Refusal(404, `No such container: ${idOrName}`);
    return container;
  }

  private networkView(network: IFakeNetwork): Json {
    return {
      Id: network.Id,
      Name: network.Name,
      Labels: network.Labels,
      IPAM: { Config: [{ Subnet: network.subnet }] },
    };
  }

  private containerView(container: IFakeContainer): Json {
    container.polls += 1;
    const healthy = container.running && container.polls > this.healthyAfterPolls;
    const status = container.running
      ? 'running'
      : container.exitCode === 0 && container.output === ''
        ? 'created'
        : 'exited';
    return {
      Id: container.Id,
      Name: `/${container.name}`,
      Image: /^sha256:[a-f0-9]{64}$/u.test(String(container.body.Image))
        ? container.body.Image
        : this.imageIdOf(String(container.body.Image)),
      State: {
        Status: status,
        Running: container.running,
        ExitCode: container.exitCode,
        Health: { Status: healthy ? 'healthy' : 'starting' },
      },
      Config: { Env: container.body.Env ?? [], Labels: container.body.Labels ?? {} },
      HostConfig: { Runtime: container.body.HostConfig?.Runtime ?? 'runc' },
    };
  }

  private startContainer(container: IFakeContainer): void {
    const labels = (container.body.Labels ?? {}) as Record<string, string>;
    if (labels['robota.personal-agent-host.kind'] === 'helper') {
      this.runHelper(container);
      return;
    }
    container.output = 'started';
    if (this.startExit !== undefined) {
      container.running = false;
      container.exitCode = this.startExit;
      return;
    }
    container.running = true;
    container.polls = 0;
    const source = String(container.body.HostConfig?.Mounts?.[0]?.Source);
    const volume = this.volumes.get(source);
    if (volume && !volume.files.has('server-access-code')) {
      volume.files.set('server-access-code', randomBytes(32).toString('base64url'));
    }
  }

  private runHelper(container: IFakeContainer): void {
    const entry = (container.body.Entrypoint ?? []) as string[];
    const finish = (exitCode: number, output: string): void => {
      container.exitCode = exitCode;
      container.output = output;
      container.running = false;
    };
    const joined = entry.join(' ');
    if (joined.startsWith('nft list table')) {
      return this.guardRules === undefined
        ? finish(1, 'Error: No such file or directory')
        : finish(0, this.listing());
    }
    if (joined.includes('nft -f')) {
      if (this.guardApplyFailure)
        return finish(this.guardApplyFailure.code, this.guardApplyFailure.output);
      const env = (container.body.Env ?? []) as string[];
      this.guardRules =
        env.find((e) => e.startsWith('GUARD_RULES='))?.slice('GUARD_RULES='.length) ?? '';
      return finish(0, this.listing());
    }
    if (joined === 'cat /proc/net/route') {
      if (this.routesFailure !== undefined) return finish(this.routesFailure, 'cat: error');
      return finish(0, this.routeTable());
    }
    if (joined === 'cat /etc/resolv.conf') return finish(0, this.resolvConf);
    if (joined === 'cat /proc/sys/kernel/osrelease') {
      this.osreleaseReads += 1;
      if (this.osreleaseFailure !== undefined) return finish(this.osreleaseFailure, 'cat: error');
      const runtime = container.body.HostConfig?.Runtime;
      const guest = runtime !== undefined && runtime === this.vmRuntimeName;
      return finish(0, `${guest ? this.guestKernel : this.kernelVersion}\n`);
    }
    if (entry[0] === 'sh' && String(entry[2]).includes('nameserver %s')) {
      this.resolverWrites.push(entry.slice(4));
      if (this.resolverWriteFailure !== undefined) {
        return finish(this.resolverWriteFailure, 'sh: error');
      }
      const mount = container.body.HostConfig?.Mounts?.find((m) => m.Target === '/r');
      const volume = this.volumes.get(String(mount?.Source));
      if (!volume || mount?.ReadOnly) return finish(1, 'sh: cannot write /r/resolv.conf');
      volume.files.set(
        'resolv.conf',
        entry
          .slice(4)
          .map((r) => `nameserver ${r}\n`)
          .join(''),
      );
      return finish(0, '');
    }
    if (joined === `cat ${ACCESS_CODE_PATH}`) {
      const source = String(container.body.HostConfig?.Mounts?.[0]?.Source);
      const code = this.volumes.get(source)?.files.get('server-access-code');
      return code === undefined
        ? finish(1, 'cat: No such file or directory')
        : finish(0, `${code}\n`);
    }
    finish(127, `unknown helper: ${joined}`);
  }

  private routeTable(): string {
    const hex = (value: number): string =>
      value.toString(16).padStart(8, '0').match(/../gu)!.reverse().join('').toUpperCase();
    const row = (iface: string, destination: number, mask: number): string =>
      `${iface}\t${hex(destination)}\t00000000\t0001\t0\t0\t0\t${hex(mask)}\t0\t0\t0`;
    const rows = [
      'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT',
      row('eth0', 0, 0),
    ];
    for (const { iface, cidr } of this.hostRoutes) {
      const [base, bits] = cidr.split('/');
      const destination = base.split('.').reduce((acc, part) => acc * 256 + Number(part), 0);
      rows.push(row(iface, destination, (2 ** 32 - 2 ** (32 - Number(bits))) >>> 0));
    }
    return `${rows.join('\n')}\n`;
  }

  private listing(): string {
    return `table inet fake {\n${this.guardRules ?? ''}\n}\n`;
  }
}
