/**
 * The concrete plumbing `the product`'s shell injects into its product profile.
 *
 * These are the product-owned I/O adapters `assembleProduct` must never construct itself: the transport
 * registry with a WS adapter bound after session construction, and the dev-only session-log replay provider. They live
 * beside the profile (not in `cli.ts`) so the entry point stays arg parsing + mode dispatch, and so the
 * "concrete transports stay in the shell, injected as data" boundary is visible in one place.
 */

import { createRequire } from 'node:module';

import {
  createRestrictedWorkspaceProjectAccess,
  findUnknownModuleNames,
  selectCommandModules,
} from '@robota-sdk/agent-framework';
import { TransportRegistry, bindTransportAdapter } from '@robota-sdk/agent-framework';
import { createFileTransportSettingsRepository } from '@robota-sdk/agent-framework/node';
import { WsTransport } from '@robota-sdk/agent-transport/ws';

import type { ISandboxClient } from '@robota-sdk/agent-tools';
import type {
  IAIProvider,
  IToolWithEventService,
  TExecutionProvider,
  TPermissionMode,
  TStatedModels,
} from '@robota-sdk/agent-core';
import type {
  IAgentDefinition,
  IFrameworkHost,
  ICreateSessionOptions,
  ICommandModule,
  IProviderErrorGuidance,
  IUnknownCommandModuleName,
  TSessionProviderOptions,
  TWorkspaceProjectAccess,
} from '@robota-sdk/agent-framework';
import { PACKS_OWN_TOOL_SURFACE } from './product-profile.js';
import type { ICliRuntimeContext } from './runtime-context.js';
import { productUserSettingsPath } from './user-settings.js';
import { withholdEnvironmentVariables } from './command-environment.js';
import { SECURE_SURFACES, startListener } from '@robota-sdk/agent-local-host';
import { productSecureMode } from './session-sealing.js';

import type { IAssembledProduct } from '@robota-sdk/agent-product';
import type { IInteractiveSession } from '@robota-sdk/agent-interface/session';
import type { IResolvedPresetOptions } from '@robota-sdk/agent-product/preset';
import type {
  IPersonalUsageReport,
  IPersonalUsageRequest,
  IUsageBySourceReport,
} from '@robota-sdk/agent-session-analytics';
import type { IProtocolSession, ISessionMessageHandlerOptions } from '@robota-sdk/agent-transport';
import type { TBoundTransportAdapter } from '@robota-sdk/agent-interface/transport';
import { reportCurrentSessionUsage } from '../usage/session-usage-reporter.js';
import type { IServeObserverOptions } from '../utils/serve-observer-args.js';

/**
 * Load the optional session-log replay provider. `@robota-sdk/agent-provider-replay` is a
 * dev/test-only package deliberately kept out of the published dependency graph, so `--session-log`
 * replay is a development capability: resolvable in the monorepo (and for anyone who installs the
 * package), and reported as unavailable — never a hard crash — in the default published CLI.
 */
export function loadReplayProvider(logFile: string, models?: TStatedModels): IAIProvider {
  let mod: {
    createReplayProviderFromNodeLogFile: (
      file: string,
      options?: { readonly models?: TStatedModels },
    ) => IAIProvider;
  };
  try {
    const requireFrom = createRequire(import.meta.url);
    mod = requireFrom('@robota-sdk/agent-provider-replay') as typeof mod;
  } catch {
    throw new Error(
      '--session-log replay requires @robota-sdk/agent-provider-replay, a dev-only package that is not bundled in the published CLI.',
    );
  }
  return mod.createReplayProviderFromNodeLogFile(logFile, models === undefined ? {} : { models });
}

/**
 * Shell-owned wiring of the default transport registry. Choosing the concrete transport is a
 * product-assembly decision, so the shell creates `WsTransport` here and binds it after the runtime
 * constructs a session. The neutral assembler never imports a concrete transport.
 */
export function createDefaultTransportRegistry(
  productRuntime: ICliRuntimeContext,
  personalUsageReporter?: (request: IPersonalUsageRequest) => IPersonalUsageReport,
  storedSessionUsageReporter?: (sessionId: string) => IUsageBySourceReport,
  driverId?: import('@robota-sdk/agent-interface/session').TDriverId,
  surface?: import('@robota-sdk/agent-interface/analytics').TUsageSurface,
  /** Binds each connection to the runtime's sessions, so a switch moves that connection alone. */
  sessionBinder?: import('@robota-sdk/agent-interface/session').ISessionBinder<IProtocolSession>,
  /** Host-owned read/write for the GUI Settings screen. */
  settingsReporter?: ISessionMessageHandlerOptions['settingsReporter'],
  /** A token the host handed over outside the environment (a supervised daemon's pipe); it wins over `PRODUCT_WS_TOKEN`. */
  transportToken?: string,
  /** The read-only observer listener `--serve --observer-port` opens beside the driver listener. */
  observer?: IServeObserverOptions,
): {
  registry: TransportRegistry;
  wsTransport: WsTransport;
  /** Present only when `observer` was given; it binds only once `bindTransports` has run. */
  observerTransport?: WsTransport;
  bindTransports: (session: IInteractiveSession) => void;
  usageReporters: Pick<
    ISessionMessageHandlerOptions,
    'personalUsageReporter' | 'usageReporter' | 'storedSessionUsageReporter'
  >;
} {
  const registry = new TransportRegistry(
    createFileTransportSettingsRepository(productUserSettingsPath(productRuntime)),
  );
  // When a host (e.g. the agent-gui Electron shell) spawns this CLI as a loopback sidecar, it
  // passes PRODUCT_WS_TOKEN (a per-launch nonce) + optional PRODUCT_WS_PORT via env. The token makes the WS
  // transport reject any unauthenticated connection before emitting session data. If absent,
  // WsTransport auto-mints a distinct authenticated launch token; neither token is persisted here.
  const wsToken = transportToken ?? productRuntime.environment['PRODUCT_WS_TOKEN'];
  // The transport holds the token from here on. Left in the environment, every tool subprocess
  // this runtime starts would inherit the credential that admits a WebSocket client.
  withholdEnvironmentVariables([
    'PRODUCT_WS_TOKEN',
    `${productRuntime.config.identity.envPrefix}WS_TOKEN`,
  ]);
  const wsPortRaw = productRuntime.environment['PRODUCT_WS_PORT'];
  const wsPort = wsPortRaw ? Number.parseInt(wsPortRaw, 10) : undefined;
  const usageReporter = reportCurrentSessionUsage;
  const wsTransport = new WsTransport({
    ...(wsToken ? { token: wsToken } : {}),
    ...(wsToken ? { allowedOrigins: ['file://'] } : {}),
    ...(wsPort !== undefined && Number.isInteger(wsPort) ? { port: wsPort } : {}),
    ...(personalUsageReporter ? { personalUsageReporter } : {}),
    ...(storedSessionUsageReporter ? { storedSessionUsageReporter } : {}),
    ...(driverId ? { driverId } : {}),
    ...(surface ? { surface } : {}),
    ...(sessionBinder ? { sessionBinder } : {}),
    ...(settingsReporter ? { settingsReporter } : {}),
    usageReporter,
  });
  // The observer listener grants `observe` and nothing more, whatever a client asks for, and it
  // binds exactly the port it was given: a busy port fails the start instead of moving to a
  // neighbour the observers were not told about. It carries no settings reporter and no
  // cross-session usage reporter, so an observer reads this session and the session list only.
  const observerTransport =
    observer === undefined
      ? undefined
      : new WsTransport({
          token: observer.token,
          port: observer.port,
          maxRetries: 0,
          role: 'observe',
          ...(driverId ? { driverId } : {}),
          ...(surface ? { surface } : {}),
          ...(sessionBinder ? { sessionBinder } : {}),
          usageReporter,
        });
  let registered = false;
  let observerRegistered = false;
  const bindObserver = (session: IInteractiveSession): void => {
    if (observerTransport === undefined) return;
    const adapter = bindTransportAdapter(observerTransport, session);
    // Not a configurable transport: `/transport` neither lists nor persists it, and it starts and
    // stops with the registry, so it lives exactly as long as the runtime.
    const bound: TBoundTransportAdapter = {
      binding: 'bound',
      name: 'ws-observer',
      lifecycle: Object.freeze({ kind: 'service' as const }),
      start: () =>
        startListener(SECURE_SURFACES['websocket-transport'], productSecureMode(productRuntime), () => adapter.start()),
      stop: () => adapter.stop(),
    };
    if (observerRegistered) registry.replace(bound);
    else {
      registry.register(bound);
      observerRegistered = true;
    }
  };
  const bindTransports = (session: IInteractiveSession): void => {
    const adapter = bindTransportAdapter(wsTransport, session);
    // The TUI, `--serve`, a daemon and the desktop sidecar all start this listener through the
    // registry, so its row gates the start of the adapter the registry holds; every other field the
    // registry and `/transport` read stays the adapter's own.
    const bound = {
      ...adapter,
      start: () =>
        startListener(SECURE_SURFACES['websocket-transport'], productSecureMode(productRuntime), () => adapter.start()),
    };
    if (registered) registry.replace(bound);
    else {
      registry.register(bound);
      registered = true;
    }
    // After the driver listener, so the registry starts it first and a port both ask for stays its.
    bindObserver(session);
  };
  // Return the WS transport so `--serve --open` can read its `boundPort` to point the served
  // monitor's `ws-url` at the actual port.
  return {
    registry,
    wsTransport,
    ...(observerTransport ? { observerTransport } : {}),
    bindTransports,
    usageReporters: {
      ...(personalUsageReporter ? { personalUsageReporter } : {}),
      usageReporter,
      ...(storedSessionUsageReporter ? { storedSessionUsageReporter } : {}),
    },
  };
}

/**
 * The command-module NAMES the assembled product will carry: `baseCommandModules` ⊕ the pack-supplied
 * names, in merge order. Deriving the names without assembling lets the shell surface the
 * unknown-preset-module notice at its original point in the startup sequence — before the
 * `init`/`--configure`/provider-config early-returns — since `findUnknownModuleNames` needs only names.
 *
 * This equals `assembleProduct(...).commandModules.map(m => m.name)` exactly, because the product's base
 * excludes every pack-supplied name, so the merge appends them with no collision and no rejection. The
 * equivalence test asserts that identity so the two cannot drift apart.
 */
export function mergedCommandModuleNames(
  baseCommandModules: readonly ICommandModule[],
  packCommandModuleNames: readonly string[],
): readonly string[] {
  return [...baseCommandModules.map((module) => module.name), ...packCommandModuleNames];
}

/**
 * Report the preset selection names that matched no command module — a short form like
 * `"editor"` instead of `agent-command-editor`, or a typo. Non-fatal: surfaced, never silently dropped.
 */
export function findUnknownPresetModuleNames(
  moduleNames: readonly string[],
  preset: Pick<IResolvedPresetOptions, 'enabledCommandModules' | 'disabledCommandModules'>,
): readonly IUnknownCommandModuleName[] {
  return findUnknownModuleNames(
    moduleNames,
    preset.enabledCommandModules,
    preset.disabledCommandModules,
  );
}

/**
 * Apply the preset's module-selection delta to the assembled base ⊕ pack SUPERSET, then append the fixed
 * modules the delta never filters (`/workflows`, caller-injected).
 *
 * "this merger only produces the base ⊕ pack superset that the preset delta then filters" — the
 * capability merge widens, the preset delta narrows, and they compose in that order.
 */
export function selectProductCommandModules(
  product: Pick<IAssembledProduct, 'commandModules'>,
  fixedCommandModules: readonly ICommandModule[],
  preset: Pick<IResolvedPresetOptions, 'enabledCommandModules' | 'disabledCommandModules'>,
): readonly ICommandModule[] {
  return [
    ...selectCommandModules(
      product.commandModules,
      preset.enabledCommandModules,
      preset.disabledCommandModules,
    ),
    ...fixedCommandModules,
  ];
}

/**
 * Report every preset command-module name that matched no module — a short form like `"editor"`
 * instead of `agent-command-editor`, or a typo. Non-fatal: surfaced, never silently dropped, never an
 * abort, mirroring the external-preset skip reporting.
 *
 * Computed from the base ⊕ pack NAME superset, so no assembly is needed and the notice still fires BEFORE
 * the `init`/`--configure`/provider-config early-returns
 */
export function reportUnknownPresetModules(
  writeError: (message: string) => void,
  baseCommandModules: readonly ICommandModule[],
  packCommandModuleNames: readonly string[],
  preset: Pick<IResolvedPresetOptions, 'enabledCommandModules' | 'disabledCommandModules'>,
): void {
  for (const { name, kind } of findUnknownPresetModuleNames(
    mergedCommandModuleNames(baseCommandModules, packCommandModuleNames),
    preset,
  )) {
    writeError(
      `Preset command-module "${name}" (${kind}) matched no module — expected the agent-command-* form; ignored.`,
    );
  }
}

/** The shell-resolved inputs `the product` hands to the kernel's runtime seam. */
export interface IProductRuntimeSeamInput {
  /** The assembled product whose overlay lays the product-owned materials on top. */
  product: IAssembledProduct<TExecutionProvider>;
  /** The platform the product's sessions run on. */
  host: IFrameworkHost;
  cwd: string;
  /** The provider with its execution, as the session options take them. */
  providerOptions: TSessionProviderOptions;
  /** The shell's already-narrowed module selection (merged superset filtered by the preset delta). */
  selectedCommandModules: readonly ICommandModule[];
  /**
   * An EXPLICIT permission mode (`--permission-mode`). Left undefined, the kernel overlays the default
   * preset's posture — which is exactly the `args.permissionMode ?? resolvedPreset.permissionMode`
   * expression each surface used to compute by hand.
   */
  permissionMode?: TPermissionMode;
  projectAccess?: TWorkspaceProjectAccess;
}

/**
 * The product-owned session options `the product`'s three presentation channels are bound to — produced by the
 * KERNEL, not re-threaded by the shell.
 *
 * `buildRuntimeOptions` returns the `TInteractiveSessionOptions` UNION, so reading back the very fields the
 * overlay just added requires narrowing to the standard branch. The shell supplies a standard-branch input, so the narrowing is sound; it is asserted
 * rather than assumed.
 */
export interface IProductRuntimeOptions {
  provider: TExecutionProvider;
  providerErrorGuidance?: IProviderErrorGuidance;
  promptFileReferenceTag?: string;
  modelCommandToolPrefix?: string;
  subagentHookEnvironmentNames?: ICreateSessionOptions['subagentHookEnvironmentNames'];
  observerFailureWarningCode?: ICreateSessionOptions['observerFailureWarningCode'];
  commandModules: readonly ICommandModule[];
  agentDefinitions: readonly IAgentDefinition[];
  /** The tool surface, grouped so every presentation channel is handed the SAME pair. */
  toolOptions: {
    additionalTools: IToolWithEventService[];
    defaultTools?: readonly IToolWithEventService[];
    /** The sandbox the shell tools run under, for the session's permission gate. */
    sandboxClient?: ISandboxClient;
    toolExecutionPolicy?: ICreateSessionOptions['toolExecutionPolicy'];
  };
  permissionMode?: TPermissionMode;
  projectAccess: TWorkspaceProjectAccess;
}

/**
 * Route `the product` through the composition kernel's RUNTIME SEAM.
 *
 * Before this, `cli.ts` consumed the kernel's MATERIALS but hand-threaded them into
 * `runPrintMode` / `runServeMode` / `renderApp`, so the overlay — pack tools → `additionalTools`, pack
 * subagents → `agentDefinitions`, the default preset's `permissionMode` — was exercised only by tests and
 * by external Mode-A consumers, never by the reference product. Now the shell resolves its own session
 * inputs, the kernel lays the product-owned materials on top, and every surface binds to that ONE result.
 */
export function buildProductRuntimeOptions(
  input: IProductRuntimeSeamInput,
): IProductRuntimeOptions {
  const projectAccess =
    input.projectAccess ??
    createRestrictedWorkspaceProjectAccess('identity-unavailable', input.cwd);
  const options = input.product.buildRuntimeOptions({
    session: {
      host: input.host,
      cwd: input.cwd,
      // `buildRuntimeOptions` takes the session fields flat; the value comes apart only here.
      ...input.providerOptions,
      commandModules: input.selectedCommandModules,
      // Hand the tool axis to the packs. The kernel's overlay appends their tools to
      // `additionalTools`; suppressing the framework tier here is what makes the packs the SOLE source.
      defaultTools: PACKS_OWN_TOOL_SURFACE,
      projectAccess,
      ...(input.permissionMode !== undefined ? { permissionMode: input.permissionMode } : {}),
    },
  });
  if ('session' in options) {
    throw new Error(
      'buildProductRuntimeOptions: the kernel returned the injected-session branch for a standard-construction input.',
    );
  }
  return {
    ...options,
    projectAccess,
    commandModules: options.commandModules ?? [],
    agentDefinitions: options.agentDefinitions ?? [],
    // `defaultTools` is deliberately NOT defaulted to `[]` here. An ABSENT tier (the framework
    // builds its own) and a SUPPRESSED tier (the packs own it) are different products, and collapsing them
    // would let the acceptance gate pass while the suppression was silently gone.
    toolOptions: {
      additionalTools: options.additionalTools ?? [],
      ...(options.defaultTools !== undefined ? { defaultTools: options.defaultTools } : {}),
    },
  };
}

/**
 * The channel-ready handler the TUI calls on every live-channel creation.
 *
 * A factory rather than a literal at the call site, because the two things it does are the same
 * subject — keeping process-level and remote-control state pointed at the channel the user is
 * actually driving — and neither is about assembling CLI options. It is called again on a
 * session-switch re-creation, which is why both targets are re-pointed rather than set once: an
 * enable that attached the previous channel would surface its async failures into a history nobody
 * is reading.
 */
export function createChannelReadyHandler<TChannel extends TLive & TRemote, TLive, TRemote>(
  setLive: (channel: TLive) => void,
  setRemoteControl: (channel: TRemote) => void,
  // Optional, because the two existing setters are what a channel MUST reach and peer
  // messaging is a capability a host may not have. A required parameter here would make every
  // caller — including tests that care about neither peer — declare an opinion about it.
  startPeers?: (channel: TChannel) => void,
): (channel: TChannel) => void {
  return (channel) => {
    setLive(channel);
    setRemoteControl(channel);
    startPeers?.(channel);
  };
}
