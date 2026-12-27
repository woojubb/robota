import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';

import { credentialsEqual } from '../../accounts/secret-store.js';
import { TarError } from '../../archive/tar.js';
import { IMAGE_ID, type ISubnetPool } from '../../config.js';
import { errorMessage, scrub } from '../../errors.js';
import {
  type IAccessCode,
  type IProcessIdentity,
  type IRuntimeDescription,
  type IRuntimePort,
  type IUnitSecrets,
  type IUnitSpec,
  type IUnitStatus,
  type MaintenanceOutcome,
  RuntimePortError,
  type StateArchive,
  STOP_STEPS,
  type UnitRunState,
} from '../port.js';
import { createArchiveHelper, fromEngineArchive, toEngineArchive } from './archive.js';
import { networkBody, unitContainerBody, volumeBody, type IVmUnit } from './bodies.js';
import { type EngineClient, isNotFound } from './engine-client.js';
import { NetworkGuard, type IGuardResult } from './guard.js';
import { validResolver } from './guard-rules.js';
import { runHelper } from './helper.js';
import { FIRST_STOP_STEP_EXIT, MAINTENANCE_HELPER } from './maintenance-helper.js';
import { conflictingRoute, parseHostRoutes } from './routes.js';
import {
  ACCESS_CODE_FILE,
  accountNetwork,
  API_KEY_VARIABLE,
  cidrsOverlap,
  GUI_PORT,
  LABEL_ACCOUNT,
  LABEL_GENERATION,
  LABEL_INSTALL,
  LABEL_KIND,
  LABEL_PROVIDER_REVISION,
  LABEL_RELEASE_REVISION,
  LABEL_SLOT,
  MAINTENANCE_REQUEST_VARIABLE,
  objectName,
  providerProbeName,
  RESOLVER_FILE,
  resolverVolumeName,
  retainReference,
  slotOfAddress,
  STATE_PATH,
  volumeName,
  WS_PORT,
} from './names.js';

const DEFAULT_READY_MS = 90_000;
const DEFAULT_HELPER_MS = 60_000;
const DEFAULT_POLL_MS = 500;
const VERIFY_PROVIDER_MS = 25_000;
const STOP_GRACE_SECONDS = '10';
/** Create, start and poll of one maintenance exec together; the helper itself gives up sooner. */
const MAINTENANCE_EXEC_MS = 10_000;
/** The helper's user: unrelated to the agent's, with no capability, so the agent cannot signal or read it. */
const MAINTENANCE_USER = '65534';
const READ_MOUNT = '/state';
const ACCESS_CODE = /^[A-Za-z0-9_-]{32,}$/u;

const RESOLVER_MOUNT = '/r';
/** Fixed script: the resolvers arrive as positional arguments and are never part of the script text. */
const WRITE_RESOLVERS =
  `: > ${RESOLVER_MOUNT}/${RESOLVER_FILE}; for r in "$@"; do ` +
  `printf 'nameserver %s\\n' "$r" >> ${RESOLVER_MOUNT}/${RESOLVER_FILE}; done; ` +
  `chmod 644 ${RESOLVER_MOUNT}/${RESOLVER_FILE}`;

const SHARED_ISOLATION: string[] = [
  'one bridge network per account: a /29, IPv4 only, no traffic between containers',
  'the image user with every capability dropped, no-new-privileges and a read-only root',
  'the state volume is the only mount; no ports are published',
  'a firewall guard on the engine host: no new connection into a unit except from the host, ' +
    'no account-to-account traffic, DNS only to the host resolvers, no private, link-local or ' +
    'carrier-grade NAT ranges',
];

const ISOLATION: string[] = [
  ...SHARED_ISOLATION,
  'memory without swap, CPUs, process count and rotated logs limited per unit',
  'one shared kernel and no disk quota: for trusted accounts only',
];

function vmIsolation(runtime: string): string[] {
  return [
    ...SHARED_ISOLATION,
    // The runtime sizes the guest from the memory and CPU limits but caps its processes itself.
    'memory without swap, CPUs and rotated logs limited per unit; processes capped per guest by the runtime',
    `a guest kernel of its own per unit, started by the ${runtime} runtime`,
    'the resolvers the guard allows, from a read-only file; no disk quota',
  ];
}

export interface IContainerRuntimeOptions {
  engine: EngineClient;
  installId: string;
  subnetPool: ISubnetPool;
  guardImage: string;
  /** Resolvers the guard allows DNS to; discovered from the engine host when absent. */
  resolvers?: readonly string[];
  /** The host's public maintenance key (base64 of the DER SubjectPublicKeyInfo) handed to every personal unit. */
  maintenanceKey: string;
  /**
   * The name of a hardware-virtualized OCI runtime installed on the engine (for example
   * `io.containerd.kata.v2`). When set, this is the vm backend: every unit is created under that
   * runtime and boots a guest kernel of its own, and the guard counts as verified only while a
   * guest is proven to run a kernel other than the engine host's. Everything else is shared with
   * the container backend.
   */
  vmRuntime?: string;
  readyTimeoutMs?: number;
  helperTimeoutMs?: number;
  pollMs?: number;
  /** The bound on one maintenance exec, create to exit. */
  maintenanceMs?: number;
  /** The clock that bounds readiness, a maintenance exec and a release fence. */
  now?: () => number;
  /** Waits between two polls; tests replace it so nothing sleeps. */
  sleep?: (ms: number) => Promise<void>;
}

interface IEngineContainer {
  Id: string;
  Image?: string;
  State: {
    Status: string;
    Running: boolean;
    StartedAt?: string;
    ExitCode: number;
    Health?: { Status: string };
  };
  Config: { Env?: string[] | null; Labels?: Record<string, string> | null };
  HostConfig?: { Runtime?: string };
}

interface IEngineVolume {
  Name: string;
  Mountpoint?: string;
  Labels?: Record<string, string> | null;
}

interface IEngineNetwork {
  Name: string;
  Labels?: Record<string, string> | null;
  IPAM?: { Config?: Array<{ Subnet?: string }> | null } | null;
}

interface IResources {
  container?: IEngineContainer;
  volume?: IEngineVolume;
  network?: IEngineNetwork;
}

async function optional<T>(promise: Promise<T>): Promise<T | undefined> {
  try {
    return await promise;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/** The helper's exit status is the only evidence of how a unit answered; anything unlisted is unknown. */
function outcomeOfExit(exitCode: number | null): MaintenanceOutcome {
  if (exitCode === 0) return 'ok';
  if (exitCode === 2) return 'busy';
  if (exitCode === 3) return 'unsupported';
  if (exitCode === 4) return 'conflict';
  if (exitCode === 5) return 'denied';
  if (exitCode === 6) return 'failed';
  const failedAt = exitCode === null ? undefined : STOP_STEPS[exitCode - FIRST_STOP_STEP_EXIT];
  return failedAt === undefined ? 'unknown' : { status: 'failed', failedAt };
}

function runState(status: string): UnitRunState {
  if (status === 'running') return 'running';
  if (status === 'exited' || status === 'dead') return 'exited';
  return 'stopped';
}

/**
 * Runs units as containers on a local or remote engine. Every object carries the install's labels,
 * so a unit is found, listed and verified removed by label and never by guess. The container is
 * created at start with the key in its environment and removed at stop, so a stopped unit holds no
 * secret.
 */
export class ContainerRuntime implements IRuntimePort {
  private readonly engine: EngineClient;
  private readonly guard: NetworkGuard;
  private readonly helperMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** A successful runtime check holds for the life of this object; a failure is asked again. */
  private vmVerified = false;

  constructor(private readonly options: IContainerRuntimeOptions) {
    this.engine = options.engine;
    this.helperMs = options.helperTimeoutMs ?? DEFAULT_HELPER_MS;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.guard = new NetworkGuard({
      engine: options.engine,
      installId: options.installId,
      guardImage: options.guardImage,
      ...(options.resolvers ? { resolvers: options.resolvers } : {}),
      helperTimeoutMs: this.helperMs,
    });
  }

  // ---- helpers -----------------------------------------------------------------------------

  private async attempt<T>(work: () => Promise<T>, secrets: readonly string[] = []): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof RuntimePortError) throw error;
      throw new RuntimePortError('failed', scrub(errorMessage(error), secrets));
    }
  }

  private checkSpec(spec: IUnitSpec): void {
    if (spec.installId !== this.options.installId) {
      throw new RuntimePortError('invalid-spec', 'The unit belongs to a different install');
    }
    if (!IMAGE_ID.test(spec.image)) {
      throw new RuntimePortError('invalid-spec', 'The unit image must be an engine image id');
    }
    if (accountNetwork(this.options.subnetPool, spec.subnetSlot) === undefined) {
      throw new RuntimePortError(
        'invalid-spec',
        `Subnet slot ${spec.subnetSlot} is outside the pool`,
      );
    }
  }

  private filters(account?: string): { filters: string } {
    const label = [`${LABEL_INSTALL}=${this.options.installId}`];
    if (account !== undefined) label.push(`${LABEL_ACCOUNT}=${account}`);
    return { filters: JSON.stringify({ label }) };
  }

  private async resources(account: string): Promise<IResources> {
    const id = this.options.installId;
    const [container, volume, network] = await Promise.all([
      optional(
        this.engine.json<IEngineContainer>('GET', `/containers/${objectName(id, account)}/json`),
      ),
      optional(this.engine.json<IEngineVolume>('GET', `/volumes/${volumeName(id, account)}`)),
      optional(this.engine.json<IEngineNetwork>('GET', `/networks/${objectName(id, account)}`)),
    ]);
    return { container, volume, network };
  }

  private statusOf(account: string, found: IResources, lenient = false): IUnitStatus {
    const { container, volume, network } = found;
    const labelled = volume?.Labels ?? network?.Labels ?? container?.Config.Labels ?? {};
    const slot =
      labelled[LABEL_SLOT] !== undefined && /^\d+$/u.test(labelled[LABEL_SLOT])
        ? Number(labelled[LABEL_SLOT])
        : slotOfAddress(
            this.options.subnetPool,
            network?.IPAM?.Config?.[0]?.Subnet?.split('/')[0] ?? '',
          );
    const addresses =
      slot === undefined ? undefined : accountNetwork(this.options.subnetPool, slot);
    // A listing must still show a unit whose slot is not in the current pool, so a failing guard
    // can stop it; it has no usable address.
    if (!addresses && !lenient) {
      throw new RuntimePortError('failed', `Unit ${account} has no readable subnet slot`);
    }
    const keyConfigured = (container?.Config.Env ?? []).some(
      (entry) =>
        (entry.startsWith(`${API_KEY_VARIABLE}=`) && entry.length > API_KEY_VARIABLE.length + 1) ||
        /^ROBOTA_AGENT_API_KEY=.+/u.test(entry),
    );
    const releaseRevision = container?.Config.Labels?.[LABEL_RELEASE_REVISION];
    const providerRevision = container?.Config.Labels?.[LABEL_PROVIDER_REVISION] || undefined;
    const generation = container?.Config.Labels?.[LABEL_GENERATION];
    return {
      account,
      ...(releaseRevision && { releaseRevision }),
      ...(generation && { generation }),
      state: container ? runState(container.State.Status) : 'stopped',
      healthy:
        container?.State.Running === true &&
        container.State.Health?.Status === 'healthy' &&
        // A vm unit that runs under another runtime has no guest kernel of its own.
        (this.options.vmRuntime === undefined ||
          container.HostConfig?.Runtime === this.options.vmRuntime),
      endpoints: addresses
        ? { host: addresses.unit, guiPort: GUI_PORT, wsPort: WS_PORT }
        : { host: '', guiPort: 0, wsPort: 0 },
      ...(container?.Image !== undefined ? { imageId: container.Image } : {}),
      ...(providerRevision !== undefined && { providerRevision }),
      keyConfigured: container?.State.Running === true ? keyConfigured : false,
    };
  }

  private async existing(account: string): Promise<{ found: IResources; status: IUnitStatus }> {
    const found = await this.resources(account);
    if (!found.container && !found.volume && !found.network) {
      throw new RuntimePortError('unknown-account', `No unit for account ${account}`);
    }
    return { found, status: this.statusOf(account, found) };
  }

  private async removeContainer(name: string): Promise<void> {
    // A container the engine already stopped answers the stop with a refusal; the removal decides.
    await optional(
      this.engine.text('POST', `/containers/${name}/stop`, { query: { t: STOP_GRACE_SECONDS } }),
    ).catch(() => undefined);
    await optional(this.engine.text('DELETE', `/containers/${name}`, { query: { force: '1' } }));
  }

  // ---- the port ----------------------------------------------------------------------------

  /**
   * In the vm backend, proves that a helper run under the vm runtime reports a kernel release other
   * than the engine host's. It only reads, so it runs on every path, and only a success is kept.
   */
  private async checkVmRuntime(runtime: string): Promise<IGuardResult> {
    if (this.vmVerified) return { state: 'verified' };
    const unverified = (reason: string): IGuardResult => ({
      state: 'unverified',
      detail: `the vm runtime ${runtime} did not run a guest with its own kernel: ${reason}`,
    });
    try {
      const info = await this.engine.json<{ KernelVersion?: string }>('GET', '/info');
      const result = await runHelper(
        this.engine,
        this.options.installId,
        {
          image: this.options.guardImage,
          entrypoint: ['cat', '/proc/sys/kernel/osrelease'],
          network: 'none',
          runtime,
        },
        this.helperMs,
      );
      if (result.exitCode !== 0)
        return unverified(`the helper failed with exit ${result.exitCode}`);
      const guest = result.output.trim();
      if (guest === '') return unverified('the helper reported no kernel release');
      if (guest === info.KernelVersion?.trim()) {
        return unverified("it reported the engine host's kernel");
      }
      this.vmVerified = true;
      return { state: 'verified' };
    } catch (error) {
      return unverified(scrub(errorMessage(error), []));
    }
  }

  /** The network guard, and in the vm backend also the proof of a guest kernel. */
  private async verifiedGuard(repair: boolean): Promise<IGuardResult> {
    const guard = repair ? await this.guard.ensure() : await this.guard.verify();
    const runtime = this.options.vmRuntime;
    if (guard.state !== 'verified' || runtime === undefined) return guard;
    return this.checkVmRuntime(runtime);
  }

  async describe(options: { repair?: boolean } = {}): Promise<IRuntimeDescription> {
    const guard = await this.verifiedGuard(options.repair !== false);
    const runtime = this.options.vmRuntime;
    return {
      backend: runtime === undefined ? 'container' : 'vm',
      guard:
        guard.detail === undefined
          ? { state: guard.state }
          : { state: guard.state, detail: guard.detail },
      isolation: runtime === undefined ? ISOLATION : vmIsolation(runtime),
    };
  }

  /**
   * Writes the resolvers the guard allows into the install's resolver volume and returns the file
   * on the engine host that a vm unit mounts. A running guest never sees a later rewrite, so this
   * runs before every start. The helper stays on the default runtime: it runs a fixed command and
   * never the account's code.
   */
  private async prepareVmUnit(runtime: string): Promise<IVmUnit> {
    const { installId } = this.options;
    const volume = resolverVolumeName(installId);
    const resolvers = await this.guard.allowedResolvers();
    for (const resolver of resolvers) {
      if (!validResolver(resolver)) {
        throw new RuntimePortError('failed', `"${resolver}" is not an IPv4 resolver address`);
      }
    }
    if (!(await optional(this.engine.json('GET', `/volumes/${volume}`)))) {
      await this.engine.json('POST', '/volumes/create', {
        body: { Name: volume, Labels: { [LABEL_INSTALL]: installId, [LABEL_KIND]: 'resolvers' } },
      });
    }
    const written = await runHelper(
      this.engine,
      installId,
      {
        image: this.options.guardImage,
        entrypoint: ['sh', '-c', WRITE_RESOLVERS, 'resolvers', ...resolvers],
        network: 'none',
        mounts: [{ volume, target: RESOLVER_MOUNT, writable: true }],
      },
      this.helperMs,
    );
    if (written.exitCode !== 0) {
      throw new RuntimePortError(
        'failed',
        `Could not write the resolver file for the vm unit (exit ${written.exitCode})`,
      );
    }
    const info = await this.engine.json<IEngineVolume>('GET', `/volumes/${volume}`);
    if (typeof info.Mountpoint !== 'string' || !posix.isAbsolute(info.Mountpoint)) {
      throw new RuntimePortError('failed', 'The engine reported no usable resolver volume path');
    }
    return { runtime, resolverFile: posix.join(info.Mountpoint, RESOLVER_FILE) };
  }

  /**
   * A subnet must not overlap another engine network or any route of the engine host. The engine
   * checks host routes only for subnets it picks itself, and a more specific route on an account
   * bridge would take the host's own gateway or resolver away.
   */
  private async checkSubnetFree(cidr: string): Promise<void> {
    const routes = await runHelper(
      this.engine,
      this.options.installId,
      {
        image: this.options.guardImage,
        entrypoint: ['cat', '/proc/net/route'],
        network: 'host',
      },
      this.helperMs,
    );
    if (routes.exitCode !== 0) {
      throw new RuntimePortError('failed', 'Could not read the routes of the engine host');
    }
    const route = conflictingRoute(parseHostRoutes(routes.output), this.options.installId, cidr);
    if (route) {
      throw new RuntimePortError(
        'failed',
        `${cidr} overlaps a route of the engine host (${route.cidr} on ${route.iface}); ` +
          'choose another subnet pool',
      );
    }
    const others = await this.engine.json<IEngineNetwork[]>('GET', '/networks');
    for (const other of others) {
      for (const config of other.IPAM?.Config ?? []) {
        if (config.Subnet && cidrsOverlap(config.Subnet, cidr)) {
          throw new RuntimePortError(
            'failed',
            `${cidr} overlaps the engine network ${other.Name} (${config.Subnet}); ` +
              'choose another subnet pool',
          );
        }
      }
    }
  }

  /** Tags the image so it outlives every container made from it; idempotent. */
  private async retainImage(imageId: string): Promise<void> {
    const [repo, tag] = retainReference(this.options.installId, imageId).split(':');
    try {
      await this.engine.text('POST', `/images/${imageId}/tag`, { query: { repo, tag } });
    } catch (error) {
      if (isNotFound(error)) {
        throw new RuntimePortError('failed', `The image ${imageId} does not exist on the engine`);
      }
      throw error;
    }
  }

  async releaseImage(imageId: string): Promise<void> {
    await this.attempt(async () => {
      // Only the retaining reference is removed; the engine deletes the image when nothing else
      // (a tag, a container) still uses it, and refuses while a unit runs from it.
      await optional(
        this.engine.text('DELETE', `/images/${retainReference(this.options.installId, imageId)}`),
      ).catch(() => undefined);
    });
  }

  async resolveImage(reference: string): Promise<string> {
    return this.attempt(async () => {
      try {
        const image = await this.engine.json<{ Id?: string }>(
          'GET',
          `/images/${encodeURI(reference)}/json`,
        );
        if (typeof image.Id !== 'string' || !IMAGE_ID.test(image.Id)) {
          throw new RuntimePortError('failed', `The engine returned no usable id for ${reference}`);
        }
        return image.Id;
      } catch (error) {
        if (isNotFound(error)) {
          throw new RuntimePortError(
            'failed',
            `The unit image ${reference} does not exist on the engine; build it first`,
          );
        }
        throw error;
      }
    });
  }

  async provision(spec: IUnitSpec): Promise<IUnitStatus> {
    this.checkSpec(spec);
    return this.attempt(async () => {
      const id = this.options.installId;
      const address = accountNetwork(this.options.subnetPool, spec.subnetSlot);
      if (!address) throw new RuntimePortError('invalid-spec', 'Subnet slot is outside the pool');
      const { account } = spec;
      const created: Array<() => Promise<unknown>> = [];
      // Everything that can refuse the subnet is asked before anything is created.
      const network = await optional(
        this.engine.json<IEngineNetwork>('GET', `/networks/${objectName(id, account)}`),
      );
      if (network) {
        const subnet = network.IPAM?.Config?.[0]?.Subnet;
        if (subnet !== address.cidr) {
          throw new RuntimePortError(
            'failed',
            `The network of ${account} is ${subnet ?? 'unreadable'}, expected ${address.cidr}`,
          );
        }
      } else {
        await this.checkSubnetFree(address.cidr);
      }
      try {
        if (!(await optional(this.engine.json('GET', `/volumes/${volumeName(id, account)}`)))) {
          await this.engine.json('POST', '/volumes/create', { body: volumeBody(spec) });
          created.push(() => this.engine.text('DELETE', `/volumes/${volumeName(id, account)}`));
        }
        if (!network) {
          await this.engine.json('POST', '/networks/create', { body: networkBody(spec, address) });
          created.push(() => this.engine.text('DELETE', `/networks/${objectName(id, account)}`));
        }
      } catch (error) {
        for (const undo of created.reverse()) await undo().catch(() => undefined);
        throw error;
      }
      return this.statusOf(account, await this.resources(account));
    });
  }

  async start(spec: IUnitSpec, secrets: IUnitSecrets): Promise<IUnitStatus> {
    this.checkSpec(spec);
    const known = [secrets.modelApiKey, secrets.agentToken].filter(
      (s): s is string => s !== undefined,
    );
    return this.attempt(async () => {
      const address = accountNetwork(this.options.subnetPool, spec.subnetSlot);
      if (!address) throw new RuntimePortError('invalid-spec', 'Subnet slot is outside the pool');
      const { found, status } = await this.existing(spec.account);
      if (!found.volume || !found.network) {
        throw new RuntimePortError('unknown-account', `Unit ${spec.account} is not provisioned`);
      }
      const guard = await this.verifiedGuard(true);
      if (guard.state !== 'verified') {
        throw new RuntimePortError(
          'guard-unverified',
          scrub(
            `The network guard is not verified${guard.detail ? ` (${guard.detail})` : ''}`,
            known,
          ),
        );
      }
      const name = objectName(this.options.installId, spec.account);
      if (
        found.container?.State.Running &&
        found.container.Image === spec.image &&
        status.providerRevision === spec.providerRevision &&
        status.releaseRevision === spec.releaseRevision
      ) {
        return this.statusOf(spec.account, found);
      }
      await this.retainImage(spec.image);
      const vmRuntime = this.options.vmRuntime;
      const vm = vmRuntime === undefined ? undefined : await this.prepareVmUnit(vmRuntime);
      if (found.container) await this.removeContainer(name);
      // Every creation is a new generation; a unit of the basic contract takes no maintenance requests.
      const maintenance =
        spec.release?.contract === 'basic-v1'
          ? undefined
          : { publicKey: this.options.maintenanceKey, generation: randomUUID() };
      await this.engine.json('POST', '/containers/create', {
        query: { name },
        body: unitContainerBody(spec, secrets, address, vm, false, maintenance),
      });
      try {
        await this.engine.text('POST', `/containers/${name}/start`);
        await this.waitUntilHealthy(name);
      } catch (error) {
        await this.removeContainer(name).catch(() => undefined);
        throw error;
      }
      return this.statusOf(spec.account, await this.resources(spec.account));
    }, known);
  }

  private async removeProviderCheck(reference: string): Promise<void> {
    await optional(
      this.engine.text('DELETE', `/containers/${encodeURIComponent(reference)}`, {
        query: { force: '1', v: '1' },
      }),
    );
  }

  async recoverProviderChecks(): Promise<void> {
    try {
      const checks = await this.engine.json<Array<{ Id: string }> | null>(
        'GET',
        '/containers/json',
        {
          query: {
            all: '1',
            filters: JSON.stringify({
              label: [`${LABEL_INSTALL}=${this.options.installId}`, `${LABEL_KIND}=provider-probe`],
            }),
          },
        },
      );
      for (const check of checks ?? []) await this.removeProviderCheck(check.Id);
    } catch {
      throw new RuntimePortError('failed', 'The host could not remove unfinished provider checks');
    }
  }

  async inspectBasicGeneration(spec: IUnitSpec, secrets: IUnitSecrets): Promise<IProcessIdentity> {
    this.checkSpec(spec);
    const unavailable = (): never => {
      throw new RuntimePortError('busy', 'Agent runtime generation is unavailable');
    };
    if (
      spec.release?.contract !== 'basic-v1' ||
      !spec.releaseRevision ||
      !secrets.modelApiKey ||
      !secrets.agentToken
    )
      return unavailable();
    const { found, status } = await this.existing(spec.account);
    const container = found.container;
    const labels = container?.Config.Labels;
    if (
      !container ||
      !status.healthy ||
      status.state !== 'running' ||
      status.imageId !== spec.image ||
      status.releaseRevision !== spec.releaseRevision ||
      status.providerRevision !== spec.providerRevision ||
      labels?.[LABEL_INSTALL] !== spec.installId ||
      labels[LABEL_ACCOUNT] !== spec.account ||
      labels[LABEL_KIND] !== 'unit'
    )
      return unavailable();
    const {
      Id: containerId,
      State: { StartedAt: startedAt },
    } = container;
    if (
      !/^[a-f0-9]{64}$/u.test(containerId) ||
      !startedAt ||
      !/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u.test(startedAt) ||
      !Number.isFinite(Date.parse(startedAt)) ||
      new Date(startedAt).toISOString().slice(0, 19) !== startedAt.slice(0, 19)
    )
      return unavailable();
    const env = container.Config.Env ?? [];
    const matches = (name: string, expected: string | undefined): boolean => {
      const entries = env.filter((entry) => entry.startsWith(name + '='));
      if (expected === undefined) return entries.length === 0;
      return entries.length === 1 && credentialsEqual(entries[0].slice(name.length + 1), expected);
    };
    if (
      !matches('ROBOTA_AGENT_API_KEY', secrets.modelApiKey) ||
      !matches('ROBOTA_AGENT_TOKEN', secrets.agentToken) ||
      !matches('ROBOTA_AGENT_PROVIDER', spec.provider.type) ||
      !matches('ROBOTA_AGENT_MODEL', spec.provider.model) ||
      !matches('ROBOTA_AGENT_BASE_URL', spec.provider.baseUrl)
    )
      return unavailable();
    return { containerId, startedAt };
  }

  async releaseFence(
    spec: IUnitSpec,
    operationId: string,
    action: 'drain' | 'resume',
  ): Promise<void> {
    this.checkSpec(spec);
    const { found, status } = await this.existing(spec.account);
    if (
      !found.container ||
      status.state !== 'running' ||
      status.releaseRevision !== spec.releaseRevision ||
      spec.release?.contract !== 'basic-v1'
    )
      throw new RuntimePortError('failed', 'The release generation changed');
    // Use the exact container ID. The host runs without a network and carries no guest credentials in this command.
    const script = `
      const [action, operationId] = process.argv.slice(1);
      const url = 'http://' + process.env.ROBOTA_AGENT_BIND + ':7360/v1/maintenance/' + action;
      async function confirm() {
        const response = await fetch(url, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
          headers: {authorization: 'Bearer ' + process.env.ROBOTA_AGENT_TOKEN, 'content-type': 'application/json'},
          body: JSON.stringify({operationId})
        });
        if (response.status === 409) return 2;
        if (response.status !== 200) return 1;
        const receipt = await response.json();
        return receipt.operationId === operationId && receipt.drained === (action === 'drain') ? 0 : 1;
      }
      confirm().then(code => process.exit(code)).catch(() => process.exit(1));
    `;
    const exec = await this.engine.json<{ Id: string }>(
      'POST',
      '/containers/' + found.container.Id + '/exec',
      {
        body: {
          Cmd: ['node', '-e', script, action, operationId],
          AttachStdout: false,
          AttachStderr: false,
        },
      },
    );
    // An Engine start response only proves the command was submitted. Kata can still report
    // Running even after a non-attached invocation returns. Only the terminal exit is a receipt.
    await this.engine.text('POST', '/exec/' + exec.Id + '/start', {
      body: { Detach: true, Tty: false },
      timeoutMs: 10000,
    });
    const deadline = this.now() + 10000;
    do {
      const result = await this.engine.json<{ Running: boolean; ExitCode: number | null }>(
        'GET',
        '/exec/' + exec.Id + '/json',
        { timeoutMs: Math.max(1, deadline - this.now()) },
      );
      if (!result.Running && Number.isInteger(result.ExitCode)) {
        if (result.ExitCode === 0) return;
        if (result.ExitCode === 2)
          throw new RuntimePortError('busy', 'The agent is busy; retry when its run completes');
        throw new RuntimePortError('failed', 'The guest could not confirm the release fence');
      }
      await this.sleep(50);
    } while (this.now() < deadline);
    throw new RuntimePortError('failed', 'The guest release fence did not finish in time');
  }

  async sendMaintenance(
    account: string,
    generation: string,
    request: string,
  ): Promise<MaintenanceOutcome> {
    const found = await this.attempt(() => this.resources(account));
    if (!found.container && !found.volume && !found.network) {
      throw new RuntimePortError('unknown-account', `No unit for account ${account}`);
    }
    const container = found.container;
    if (!container?.State.Running || container.Config.Labels?.[LABEL_GENERATION] !== generation) {
      return 'unknown';
    }
    // From here the request may have reached the unit, so nothing but its own answer is believed.
    const deadline = this.now() + (this.options.maintenanceMs ?? MAINTENANCE_EXEC_MS);
    const remaining = (): number => Math.max(1, deadline - this.now());
    try {
      const exec = await this.engine.json<{ Id: string }>(
        'POST',
        `/containers/${container.Id}/exec`,
        {
          timeoutMs: remaining(),
          body: {
            Cmd: ['node', '-e', MAINTENANCE_HELPER],
            User: MAINTENANCE_USER,
            Env: [`${MAINTENANCE_REQUEST_VARIABLE}=${request}`],
            AttachStdout: false,
            AttachStderr: false,
          },
        },
      );
      await this.engine.text('POST', `/exec/${exec.Id}/start`, {
        body: { Detach: true, Tty: false },
        timeoutMs: remaining(),
      });
      do {
        const result = await this.engine.json<{ Running: boolean; ExitCode: number | null }>(
          'GET',
          `/exec/${exec.Id}/json`,
          { timeoutMs: remaining() },
        );
        if (!result.Running && Number.isInteger(result.ExitCode)) {
          return outcomeOfExit(result.ExitCode);
        }
        await this.sleep(50);
      } while (this.now() < deadline);
    } catch {
      // The engine's words can carry the request; the outcome is all that is reported.
    }
    return 'unknown';
  }

  async verifyProvider(spec: IUnitSpec, secrets: IUnitSecrets): Promise<void> {
    this.checkSpec(spec);
    const name = providerProbeName(this.options.installId, spec.account);
    try {
      const address = accountNetwork(this.options.subnetPool, spec.subnetSlot);
      const { found } = await this.existing(spec.account);
      if (address === undefined || found.network === undefined || found.container !== undefined) {
        throw new Error('The account network is unavailable or its unit still exists');
      }
      const guard = await this.verifiedGuard(true);
      if (guard.state !== 'verified') throw new Error('The network guard is not verified');
      const vmRuntime = this.options.vmRuntime;
      const vm = vmRuntime === undefined ? undefined : await this.prepareVmUnit(vmRuntime);
      await this.removeProviderCheck(name);
      try {
        await this.engine.json('POST', '/containers/create', {
          query: { name },
          body: unitContainerBody(spec, secrets, address, vm, true),
        });
        await this.engine.text('POST', `/containers/${name}/start`, { timeoutMs: this.helperMs });
        const result = await this.engine.json<{
          StatusCode: number;
          Error?: { Message?: string } | null;
        }>('POST', `/containers/${name}/wait`, {
          query: { condition: 'not-running' },
          timeoutMs: VERIFY_PROVIDER_MS,
        });
        if (result.StatusCode !== 0 || result.Error?.Message)
          throw new Error('Provider check failed');
      } finally {
        await this.removeProviderCheck(name);
      }
    } catch {
      // Engine and provider output can carry credentials. Report only the check outcome.
      throw new RuntimePortError('failed', 'The unit could not complete a provider check');
    }
  }

  private async waitUntilHealthy(name: string): Promise<void> {
    const deadline = this.now() + (this.options.readyTimeoutMs ?? DEFAULT_READY_MS);
    const poll = this.options.pollMs ?? DEFAULT_POLL_MS;
    for (;;) {
      const container = await this.engine.json<IEngineContainer>('GET', `/containers/${name}/json`);
      if (!container.State.Running) {
        throw new Error(`The unit exited while starting (exit code ${container.State.ExitCode})`);
      }
      if (container.State.Health?.Status === 'healthy') return;
      if (this.now() >= deadline) throw new Error('The unit did not become healthy in time');
      await this.sleep(poll);
    }
  }

  async stop(account: string): Promise<void> {
    await this.attempt(async () => {
      // Not through `existing`: a unit whose slot lies outside the current pool is listed with no
      // address, and the guard path must still be able to stop it.
      const found = await this.resources(account);
      if (!found.container && !found.volume && !found.network) {
        throw new RuntimePortError('unknown-account', `No unit for account ${account}`);
      }
      await this.removeProviderCheck(providerProbeName(this.options.installId, account));
      if (found.container) await this.removeContainer(found.container.Id);
    });
  }

  async destroy(account: string): Promise<void> {
    await this.attempt(async () => {
      const id = this.options.installId;
      await this.removeProviderCheck(providerProbeName(id, account));
      await this.removeContainer(objectName(id, account));
      await optional(this.engine.text('DELETE', `/networks/${objectName(id, account)}`));
      await optional(this.engine.text('DELETE', `/volumes/${volumeName(id, account)}`));
      const query = this.filters(account);
      const [containers, volumes, networks] = await Promise.all([
        this.engine.json<unknown[] | null>('GET', '/containers/json', {
          query: { all: '1', ...query },
        }),
        this.engine.json<{ Volumes?: unknown[] | null }>('GET', '/volumes', { query }),
        this.engine.json<unknown[] | null>('GET', '/networks', { query }),
      ]);
      const left = [
        ...(containers ?? []).map(() => 'container'),
        ...(volumes.Volumes ?? []).map(() => 'volume'),
        ...(networks ?? []).map(() => 'network'),
      ];
      if (left.length > 0) {
        throw new RuntimePortError(
          'failed',
          `Destroying ${account} left ${left.join(', ')} behind in the engine`,
        );
      }
    });
  }

  async inspect(account: string): Promise<IUnitStatus> {
    return this.attempt(async () => (await this.existing(account)).status);
  }

  async list(): Promise<IUnitStatus[]> {
    return this.attempt(async () => {
      const query = this.filters();
      const [containers, volumes, networks] = await Promise.all([
        this.engine.json<Array<{ Labels?: Record<string, string> | null }> | null>(
          'GET',
          '/containers/json',
          {
            query: { all: '1', ...query },
          },
        ),
        this.engine.json<{ Volumes?: IEngineVolume[] | null }>('GET', '/volumes', { query }),
        this.engine.json<IEngineNetwork[] | null>('GET', '/networks', { query }),
      ]);
      const accounts = new Set<string>();
      for (const labels of [
        ...(containers ?? []).map((c) => c.Labels),
        ...(volumes.Volumes ?? []).map((v) => v.Labels),
        ...(networks ?? []).map((n) => n.Labels),
      ]) {
        const account = labels?.[LABEL_ACCOUNT];
        if (account) accounts.add(account);
      }
      const statuses: IUnitStatus[] = [];
      for (const account of [...accounts].sort()) {
        const found = await this.resources(account);
        if (found.container || found.volume || found.network) {
          statuses.push(this.statusOf(account, found, true));
        }
      }
      return statuses;
    });
  }

  async accessCode(spec: IUnitSpec): Promise<IAccessCode> {
    this.checkSpec(spec);
    const account = spec.account;
    return this.attempt(async () => {
      const { found } = await this.existing(account);
      if (!found.volume) {
        throw new RuntimePortError('no-access-code', `Unit ${account} has no state yet`);
      }
      // The volume is read by a throwaway container, so the code is available stopped or running.
      const result = await runHelper(
        this.engine,
        this.options.installId,
        {
          image: spec.release ? await this.resolveImage(this.options.guardImage) : spec.image,
          ...(spec.release && { user: '1000:1000' }),
          entrypoint: ['cat', `${READ_MOUNT}/${ACCESS_CODE_FILE}`],
          mounts: [{ volume: found.volume.Name, target: READ_MOUNT }],
        },
        this.helperMs,
      );
      const code = result.output.trim();
      if (result.exitCode !== 0) {
        throw new RuntimePortError('no-access-code', `Unit ${account} has not started yet`);
      }
      if (!ACCESS_CODE.test(code)) {
        throw new RuntimePortError('failed', `Unit ${account} holds an unreadable access code`);
      }
      return { code };
    });
  }

  /** The unit's volume, once it is known that nothing is running from it. */
  private async idleVolume(spec: IUnitSpec): Promise<IEngineVolume> {
    const { found } = await this.existing(spec.account);
    if (!found.volume) {
      throw new RuntimePortError('unknown-account', `Unit ${spec.account} has no state volume`);
    }
    if (found.container?.State.Running) {
      throw new RuntimePortError('failed', `Unit ${spec.account} is running; stop it first`);
    }
    return found.volume;
  }

  async exportState(spec: IUnitSpec): Promise<StateArchive> {
    this.checkSpec(spec);
    const volume = await this.attempt(() => this.idleVolume(spec));
    return this.exportStream(spec, volume);
  }

  /** The helper exists only while the archive is read, and only once someone starts reading. */
  private async *exportStream(spec: IUnitSpec, volume: IEngineVolume): AsyncGenerator<Buffer> {
    let helper: Awaited<ReturnType<typeof createArchiveHelper>> | undefined;
    try {
      helper = await createArchiveHelper(this.engine, this.options.installId, {
        image: spec.release ? await this.resolveImage(this.options.guardImage) : spec.image,
        volume: volume.Name,
        writable: false,
      });
      // The `/.` form names the directory's contents, so entries come as `./…` with no wrapper.
      const response = await this.engine.download('GET', `/containers/${helper.id}/archive`, {
        query: { path: `${STATE_PATH}/.` },
      });
      yield* fromEngineArchive(response);
    } catch (error) {
      if (error instanceof RuntimePortError || error instanceof TarError) throw error;
      throw new RuntimePortError('failed', errorMessage(error));
    } finally {
      await helper?.remove();
    }
  }

  async importState(spec: IUnitSpec, archive: StateArchive): Promise<void> {
    this.checkSpec(spec);
    await this.attempt(async () => {
      const volume = await this.idleVolume(spec);
      const { installId } = this.options;
      const name = objectName(installId, spec.account);
      // The volume is replaced, not merged into: an extraction only adds, so the old state goes
      // first. A stopped unit leaves no container using it, but an exited one may.
      await this.removeContainer(name);
      await this.engine.text('DELETE', `/volumes/${volume.Name}`);
      await this.engine.json('POST', '/volumes/create', { body: volumeBody(spec) });
      const helper = await createArchiveHelper(this.engine, installId, {
        image: spec.release ? await this.resolveImage(this.options.guardImage) : spec.image,
        volume: volume.Name,
        writable: true,
      });
      try {
        await this.engine.upload(
          'PUT',
          `/containers/${helper.id}/archive`,
          toEngineArchive(archive),
          {
            query: { path: STATE_PATH },
          },
        );
      } finally {
        await helper.remove();
      }
    });
  }
}
