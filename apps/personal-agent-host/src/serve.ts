import { join } from 'node:path';

import { pinDefinition } from './releases.js';
import { startProjectApi } from './project-api/server.js';
import { PROJECTS_SETTING, readProjects } from './project-api/projects.js';
import { adminPaths } from './admin/paths.js';
import { createAdminServer, type IAdminServerDeps } from './admin/server.js';
import { bindAdminSocket } from './admin/socket.js';
import { SecretStore } from './accounts/secret-store.js';
import { AccountStore } from './accounts/store.js';
import { Spool } from './archive/spool.js';
import { AuditLog } from './audit.js';
import { ALLOW_CONTAINER_SETTING, type IHostConfig, loadConfig } from './config.js';
import { ControlPlane } from './control-plane.js';
import { errorMessage, HostError } from './errors.js';
import { MaintenanceKey } from './maintenance.js';
import { CaddyProxy, unixSocketTransport } from './proxy/caddy.js';
import { FakeProxy } from './proxy/fake.js';
import { realSchedule, RECONCILE_AUDIT_WRITE_FAILURE, type Schedule } from './reconcile.js';
import type { IProxyPort } from './proxy/port.js';
import { FakeRuntime } from './runtime/fake.js';
import { ContainerRuntime } from './runtime/container/backend.js';
import { EngineClient } from './runtime/container/engine-client.js';
import type { IRuntimePort } from './runtime/port.js';

/** The only way to serve without a real backend; named so it cannot be set by accident. */
export const FAKE_RUNTIME_SETTING = 'PERSONAL_AGENT_HOST_DEV_FAKE_RUNTIME';
const RECONCILE_SETTING = 'PERSONAL_AGENT_HOST_RECONCILE_SECONDS';
const DEFAULT_RECONCILE_SECONDS = 30;
/** Live connections get this long to finish before shutdown cuts them. */
export const DRAIN_MS = 5_000;

export interface IServeOptions {
  log(line: string): void;
  /** A runtime to serve with instead of the configured backend; for tests. */
  runtime?: IRuntimePort;
  proxy?: IProxyPort;
  reconcileMs?: number;
  /** Replaces the timers of the reconcile loop, of its steps and of the shutdown grace; for tests. */
  schedule?: Schedule;
}

export interface IRunningHost {
  config: IHostConfig;
  socket: string;
  plane: ControlPlane;
  /** Settles when the scheduled pass under way, if any, has ended and the next one is scheduled. */
  passEnded(): Promise<void>;
  /** Stops accepting commands, lets running ones finish, and removes the socket. Idempotent. */
  stop(): Promise<void>;
}

function reconcileMs(env: NodeJS.ProcessEnv): number {
  const raw = (env[RECONCILE_SETTING] ?? '').trim();
  if (raw === '') return DEFAULT_RECONCILE_SECONDS * 1000;
  if (!/^\d+$/u.test(raw) || Number(raw) < 1 || Number(raw) > 3600) {
    throw new HostError(
      'config-invalid',
      `${RECONCILE_SETTING} must be a whole number from 1 to 3600`,
    );
  }
  return Number(raw) * 1000;
}

function fakeAllowed(env: NodeJS.ProcessEnv): boolean {
  const raw = (env[FAKE_RUNTIME_SETTING] ?? '').trim();
  if (raw === '' || raw === 'false' || raw === '0') return false;
  if (raw === 'true' || raw === '1') return true;
  throw new HostError('config-invalid', `${FAKE_RUNTIME_SETTING} must be true or false`);
}

/** The configured proxy when the operator named one, else the in-memory fake that serves nothing. */
function chooseProxy(
  config: IHostConfig,
  options: IServeOptions,
  log: (line: string) => void,
): IProxyPort {
  if (options.proxy) return options.proxy;
  if (config.proxy) {
    const { configPath, adminSocket, adminListen, bind } = config.proxy;
    log(
      `Proxy: configuration ${bind ? `${configPath}.loopback` : configPath}, admin socket ${adminSocket}`,
    );
    return new CaddyProxy({
      configPath,
      transport: unixSocketTransport(adminSocket),
      settings: {
        tls: config.tls,
        adminListen,
        ...(bind !== undefined ? { bind } : {}),
        ...(config.httpPort !== undefined ? { httpPort: config.httpPort } : {}),
        ...(config.httpsPort !== undefined ? { httpsPort: config.httpsPort } : {}),
      },
    });
  }
  log('WARNING: no proxy is configured; accounts run but no site is served');
  return new FakeProxy();
}

function chooseBackend(
  env: NodeJS.ProcessEnv,
  config: IHostConfig,
  installId: string,
  options: IServeOptions,
  log: (line: string) => void,
  maintenanceKey: string,
): { runtime: IRuntimePort; proxy: IProxyPort } {
  if (options.runtime) {
    return { runtime: options.runtime, proxy: chooseProxy(config, options, log) };
  }
  if (!fakeAllowed(env)) {
    // The vm backend gives every unit a guest kernel of its own. Containers share the host's kernel,
    // so that backend runs only when the operator has said the accounts are trusted. Both need the
    // image that applies the network guard.
    if (config.vmRuntime !== undefined && config.guardImage !== undefined) {
      log(
        `VM backend: every unit runs in a guest of its own under the ${config.vmRuntime} runtime; ` +
          `engine ${config.engineEndpoint}`,
      );
      return {
        runtime: new ContainerRuntime({
          engine: new EngineClient({ endpoint: config.engineEndpoint }),
          installId,
          subnetPool: config.subnetPool,
          guardImage: config.guardImage,
          ...(config.dnsServers ? { resolvers: config.dnsServers } : {}),
          maintenanceKey,
          vmRuntime: config.vmRuntime,
        }),
        proxy: chooseProxy(config, options, log),
      };
    }
    if (config.allowContainer && config.guardImage !== undefined) {
      log(
        `Container backend: accounts share this engine's kernel and are for trusted people only; ` +
          `engine ${config.engineEndpoint}`,
      );
      return {
        runtime: new ContainerRuntime({
          engine: new EngineClient({ endpoint: config.engineEndpoint }),
          installId,
          subnetPool: config.subnetPool,
          guardImage: config.guardImage,
          ...(config.dnsServers ? { resolvers: config.dnsServers } : {}),
          maintenanceKey,
        }),
        proxy: chooseProxy(config, options, log),
      };
    }
    throw new HostError(
      'refused',
      'No runtime backend is available. Set PERSONAL_AGENT_HOST_VM_RUNTIME for the vm backend, or ' +
        `${ALLOW_CONTAINER_SETTING}=true for the container backend, which runs only for trusted accounts; ` +
        'either needs PERSONAL_AGENT_HOST_GUARD_IMAGE (an image with the firewall tool). ' +
        `For tests and development only, ${FAKE_RUNTIME_SETTING}=true serves with an in-memory fake`,
    );
  }
  log(
    `WARNING: ${FAKE_RUNTIME_SETTING} is set; units are in-memory fakes and nothing is isolated or proxied`,
  );
  return { runtime: new FakeRuntime({ maintenanceKey }), proxy: chooseProxy(config, options, log) };
}

/**
 * Composes the control plane, binds the admin socket (which doubles as the single-instance lock),
 * finishes what a crash left, and keeps reconciling until stopped.
 */
export async function startServe(
  env: NodeJS.ProcessEnv,
  options: IServeOptions,
): Promise<IRunningHost> {
  const { log } = options;
  const config = loadConfig(env);
  const interval = options.reconcileMs ?? reconcileMs(env);
  const schedule = options.schedule ?? realSchedule;
  const paths = adminPaths({ PERSONAL_AGENT_HOST_STATE_DIR: config.stateDir });

  let open!: (deps: IAdminServerDeps | undefined) => void;
  const ready = new Promise<IAdminServerDeps | undefined>((resolve) => {
    open = resolve;
  });
  const { server, drain } = createAdminServer(ready, schedule);
  const bound = await bindAdminSocket(server, paths);
  const close = async (): Promise<void> => {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await bound.release();
  };
  let closeProjects: (() => Promise<void>) | undefined;
  let plane: ControlPlane;
  let audit: AuditLog;
  let stopping = false;
  let cancelNext: (() => void) | undefined;
  let pass: Promise<void> = Promise.resolve();

  const reconcileOnce = async (): Promise<void> => {
    try {
      const report = await plane.reconcile();
      if (report.failed.some((failure) => failure.reason === RECONCILE_AUDIT_WRITE_FAILURE)) {
        log('reconcile: audit log write failed');
      }
    } catch (error) {
      log(`reconcile failed: ${errorMessage(error)}`);
    }
  };
  const scheduleNext = (): void => {
    if (stopping) return;
    cancelNext = schedule(() => {
      pass = reconcileOnce().then(scheduleNext);
    }, interval);
  };

  try {
    // The socket owns the state directory. Load records only after winning it, so a previous host
    // cannot commit a record between this process reading the file and becoming its next writer.
    const store = await AccountStore.open(config.stateDir);
    // Pin even unused templates before either API admits requests against this catalog.
    for (const release of config.releaseCatalog ?? [])
      await pinDefinition(config.stateDir, release);
    const maintenanceKey = await MaintenanceKey.open(config.stateDir);
    const { runtime, proxy } = chooseBackend(
      env,
      config,
      store.installId,
      options,
      log,
      maintenanceKey.publicKey,
    );
    const secrets = await SecretStore.open(config.stateDir);
    audit = await AuditLog.open(join(config.stateDir, 'audit.log'));
    const spool = await Spool.open(config.stateDir);
    await spool.clear();
    plane = new ControlPlane({
      config,
      store,
      secrets,
      audit,
      runtime,
      proxy,
      spool,
      maintenanceKey,
      schedule,
    });
    const policy = env[PROJECTS_SETTING];
    if (policy) {
      const projects = await readProjects(policy);
      await plane.protectCreationProjects(
        projects.filter((p) => p.creationMode === 'operations').map((p) => p.id),
      );
    }
    const recovered = await plane.recover();
    if (recovered.length > 0) log(`recovered unfinished accounts: ${recovered.join(', ')}`);
    await reconcileOnce();
    if (policy)
      closeProjects = await startProjectApi(
        policy,
        config.stateDir,
        plane,
        config.releaseCatalog ?? [],
      );
  } catch (error) {
    open(undefined);
    await drain(0);
    await close();
    throw error;
  }
  open({ plane, audit });
  scheduleNext();
  log(`serving ${config.baseDomain} on ${paths.socket}`);

  let stopped: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopped ??= (async () => {
      stopping = true;
      cancelNext?.();
      await Promise.all([closeProjects?.(), drain(DRAIN_MS), pass]);
      await plane.waitForIdle();
      await close();
    })();
    return stopped;
  };
  return { config, socket: paths.socket, plane, passEnded: () => pass, stop };
}
