import type { IUnitSecrets, IUnitSpec } from '../port.js';
import {
  API_KEY_VARIABLE,
  bridgeName,
  GUI_PORT,
  INGRESS_VARIABLE,
  DETACH_FROM_COMPOSE,
  GENERATION_VARIABLE,
  LABEL_ACCOUNT,
  LABEL_GENERATION,
  LABEL_INSTALL,
  LABEL_KIND,
  LABEL_PROVIDER_REVISION,
  LABEL_RELEASE_REVISION,
  LABEL_SLOT,
  MAINTENANCE_KEY_VARIABLE,
  objectName,
  STATE_PATH,
  volumeName,
  type IAccountNetwork,
} from './names.js';

const MB = 1024 * 1024;
const NANO = 1_000_000_000;
const TMP_SIZE_MB = 256;
const LOG_MAX_SIZE = '10m';
const LOG_MAX_FILES = '3';
const HEALTH_INTERVAL_S = 2;
const HEALTH_TIMEOUT_S = 3;
const HEALTH_START_S = 20;
const HEALTH_RETRIES = 3;

export type EngineBody = Record<string, unknown>;

export function unitLabels(
  spec: IUnitSpec,
  kind: 'unit' | 'helper' | 'provider-probe' = 'unit',
): Record<string, string> {
  return {
    [LABEL_INSTALL]: spec.installId,
    [LABEL_ACCOUNT]: spec.account,
    [LABEL_SLOT]: String(spec.subnetSlot),
    [LABEL_KIND]: kind,
  };
}

export function volumeBody(spec: IUnitSpec): EngineBody {
  return { Name: volumeName(spec.installId, spec.account), Labels: unitLabels(spec) };
}

/** One bridge per account: an explicit /29, IPv4 only, no traffic between containers. */
export function networkBody(spec: IUnitSpec, network: IAccountNetwork): EngineBody {
  return {
    Name: objectName(spec.installId, spec.account),
    Driver: 'bridge',
    EnableIPv6: false,
    Internal: false,
    Attachable: false,
    CheckDuplicate: true,
    IPAM: {
      Driver: 'default',
      Config: [{ Subnet: network.cidr, Gateway: network.gateway }],
    },
    Options: {
      'com.docker.network.bridge.name': bridgeName(spec.installId, spec.subnetSlot),
      'com.docker.network.bridge.enable_icc': 'false',
      'com.docker.network.bridge.enable_ip_masquerade': 'true',
    },
    Labels: unitLabels(spec),
  };
}

/** The probe the engine runs inside the unit: the forwarder's address, answering 200 once the app is ready. */
const HEALTH_SCRIPT =
  `require('http').get({host:process.env.${INGRESS_VARIABLE},port:${GUI_PORT},path:'/',` +
  `headers:{host:'127.0.0.1'},timeout:2500},r=>process.exit(r.statusCode===200?0:1))` +
  `.on('error',()=>process.exit(1)).on('timeout',()=>process.exit(1))`;

/**
 * The environment of a unit. The key is the only secret in it, passed under a variable whose name
 * the agent is told. The launcher provider and its key stay in the process environment.
 */
function providerEnvironment(spec: IUnitSpec, secrets: IUnitSecrets): string[] {
  const env = [`PERSONAL_AGENT_PROVIDER=${spec.provider.type}`];
  if (spec.provider.model !== undefined) env.push(`PERSONAL_AGENT_MODEL=${spec.provider.model}`);
  if (spec.provider.baseUrl !== undefined)
    env.push(`PERSONAL_AGENT_BASE_URL=${spec.provider.baseUrl}`);
  if (secrets.modelApiKey !== undefined && secrets.modelApiKey !== '') {
    env.push(
      `PERSONAL_AGENT_API_KEY_ENV=${API_KEY_VARIABLE}`,
      `${API_KEY_VARIABLE}=${secrets.modelApiKey}`,
    );
  }
  return env;
}

/** What lets a personal unit take maintenance requests: the host's public key and this container's generation. */
export interface IMaintenanceIdentity {
  publicKey: string;
  generation: string;
}

export function unitEnvironment(
  spec: IUnitSpec,
  secrets: IUnitSecrets,
  address: string,
  maintenance?: IMaintenanceIdentity,
): string[] {
  if (spec.release?.contract === 'basic-v1') {
    return [
      'ROBOTA_AGENT_BIND=' + address,
      'ROBOTA_AGENT_PROVIDER=' + spec.provider.type,
      'ROBOTA_AGENT_RECIPE_JSON=' + JSON.stringify(spec.release.recipe ?? {}),
      ...(spec.provider.model === undefined ? [] : ['ROBOTA_AGENT_MODEL=' + spec.provider.model]),
      ...(spec.provider.baseUrl === undefined
        ? []
        : ['ROBOTA_AGENT_BASE_URL=' + spec.provider.baseUrl]),
      ...(secrets.modelApiKey === undefined ? [] : ['ROBOTA_AGENT_API_KEY=' + secrets.modelApiKey]),
      ...(secrets.agentToken === undefined ? [] : ['ROBOTA_AGENT_TOKEN=' + secrets.agentToken]),
    ];
  }
  return [
    `PERSONAL_AGENT_PUBLIC_URL=${spec.publicOrigin}`,
    `${INGRESS_VARIABLE}=${address}`,
    ...providerEnvironment(spec, secrets),
    ...(maintenance
      ? [
          `${MAINTENANCE_KEY_VARIABLE}=${maintenance.publicKey}`,
          `${GENERATION_VARIABLE}=${maintenance.generation}`,
        ]
      : []),
  ];
}

/** How a unit runs under a hardware-virtualized runtime. */
export interface IVmUnit {
  runtime: string;
  /** A file on the engine host that replaces the unit's resolver configuration. */
  resolverFile: string;
}

/**
 * Everything that hardens and limits a unit. No published ports, no restart policy, one mount; a vm
 * unit adds its runtime and a read-only resolver file, because the engine's embedded resolver lives
 * in a network namespace a guest cannot reach.
 */
export function unitContainerBody(
  spec: IUnitSpec,
  secrets: IUnitSecrets,
  network: IAccountNetwork,
  vm?: IVmUnit,
  probe = false,
  maintenance?: IMaintenanceIdentity,
): EngineBody {
  const net = objectName(spec.installId, spec.account);
  // The tmpfs shadows the image's declared VOLUME. No account storage is available in a probe.
  const basic = spec.release?.contract === 'basic-v1';
  const statePath = basic ? '/var/lib/robota-agent' : STATE_PATH;
  const healthScript = basic
    ? HEALTH_SCRIPT.replace(INGRESS_VARIABLE, 'ROBOTA_AGENT_BIND').replace(
        "path:'/'",
        "path:'/health'",
      )
    : HEALTH_SCRIPT;
  const stateMount = probe
    ? { Type: 'tmpfs', Target: statePath, TmpfsOptions: { SizeBytes: MB, Mode: 0o700 } }
    : { Type: 'volume', Source: volumeName(spec.installId, spec.account), Target: statePath };
  return {
    Image: spec.image,
    Hostname: spec.account,
    Env: probe
      ? providerEnvironment(spec, secrets)
      : unitEnvironment(spec, secrets, network.unit, maintenance),
    ...(probe && { Entrypoint: ['tini', '--', 'personal-agent', 'check-provider'], Cmd: [] }),
    Labels: {
      ...unitLabels(spec, probe ? 'provider-probe' : 'unit'),
      ...DETACH_FROM_COMPOSE,
      [LABEL_PROVIDER_REVISION]: spec.providerRevision ?? '',
      ...(spec.releaseRevision && { [LABEL_RELEASE_REVISION]: spec.releaseRevision }),
      ...(!probe && !basic && maintenance && { [LABEL_GENERATION]: maintenance.generation }),
    },
    Healthcheck: probe
      ? { Test: ['NONE'] }
      : {
          Test: ['CMD', 'node', '-e', healthScript],
          Interval: HEALTH_INTERVAL_S * NANO,
          Timeout: HEALTH_TIMEOUT_S * NANO,
          StartPeriod: HEALTH_START_S * NANO,
          Retries: HEALTH_RETRIES,
        },
    HostConfig: {
      Privileged: false,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      ReadonlyRootfs: true,
      Tmpfs: { '/tmp': `rw,nosuid,nodev,size=${TMP_SIZE_MB}m` },
      ...(vm ? { Runtime: vm.runtime } : {}),
      Mounts: [
        stateMount,
        ...(vm
          ? [{ Type: 'bind', Source: vm.resolverFile, Target: '/etc/resolv.conf', ReadOnly: true }]
          : []),
      ],
      NetworkMode: net,
      PublishAllPorts: false,
      PortBindings: {},
      Memory: spec.limits.memoryMb * MB,
      MemorySwap: spec.limits.memoryMb * MB,
      NanoCpus: Math.round(spec.limits.cpus * NANO),
      PidsLimit: spec.limits.pids,
      LogConfig: probe
        ? { Type: 'none' }
        : {
            Type: 'json-file',
            Config: { 'max-size': LOG_MAX_SIZE, 'max-file': LOG_MAX_FILES },
          },
      RestartPolicy: { Name: 'no' },
    },
    NetworkingConfig: {
      EndpointsConfig: {
        [net]: { IPAMConfig: { IPv4Address: network.unit } },
      },
    },
  };
}
