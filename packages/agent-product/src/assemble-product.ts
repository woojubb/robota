import { mergeCapabilityPacks } from './capability-pack/index.js';
import {
  createProviderFromConfig,
  isManagedRunProvider,
  ManagedRunUnavailableError,
} from '@robota-sdk/agent-core';
import { buildRuntimeSession } from '@robota-sdk/agent-framework';
import { createPresetRegistry } from './preset/index.js';

import type { IAssembledProduct, IBuildRuntimeInput, IProductProfile } from './product-profile.js';
import type { TCompositionFieldPolicy } from './capability-pack/index.js';
import type {
  FunctionTool,
  IProviderDefinition,
  TProviderDefinition,
  TExecutionProvider,
  IToolWithEventService,
  TPermissionMode,
} from '@robota-sdk/agent-core';
import type {
  IAgentDefinition,
  ICommandHostAdapters,
  ICommandModule,
  TInteractiveSessionOptions,
} from '@robota-sdk/agent-framework';
import type { IPresetRegistry, IResolvedPresetOptions } from './preset/index.js';

export const PRODUCT_PROFILE_FIELD_POLICIES = {
  id: 'surfaced',
  agentName: 'surfaced',
  version: 'surfaced',
  providerDefinitions: 'consumed-and-surfaced',
  providerSettings: 'consumed',
  provider: 'consumed-and-surfaced',
  providerErrorGuidance: 'consumed',
  promptFileReferenceTag: 'consumed',
  modelCommandToolPrefix: 'consumed',
  subagentHookEnvironmentNames: 'consumed',
  observerFailureWarningCode: 'consumed',
  presets: 'consumed',
  presetRegistry: 'consumed-and-surfaced',
  defaultPresetId: 'consumed-and-surfaced',
  presetContext: 'consumed',
  packs: 'consumed',
  baseCommandModules: 'consumed',
  backgroundTaskRunners: 'surfaced',
  subagentRunnerFactory: 'surfaced',
  transports: 'consumed-and-surfaced',
} as const satisfies Record<keyof IProductProfile, TCompositionFieldPolicy>;

/** The product-owned materials the assembler overlays onto the shell-supplied session options. */
interface IOverlayMaterials {
  provider: TExecutionProvider | undefined;
  providerErrorGuidance: IProductProfile['providerErrorGuidance'];
  promptFileReferenceTag: IProductProfile['promptFileReferenceTag'];
  modelCommandToolPrefix: IProductProfile['modelCommandToolPrefix'];
  subagentHookEnvironmentNames: IProductProfile['subagentHookEnvironmentNames'];
  observerFailureWarningCode: IProductProfile['observerFailureWarningCode'];
  commandModules: readonly ICommandModule[];
  tools: readonly FunctionTool[];
  subagents: readonly IAgentDefinition[];
  defaultPermissionMode: TPermissionMode | undefined;
  /** The instance preset registry, so `/preset` discovers this product's presets. */
  presetRegistry: IPresetRegistry;
}

type TAssembledForDefinitions<D extends TProviderDefinition, P extends TExecutionProvider> = Omit<
  IAssembledProduct<TExecutionProvider>,
  'provider' | 'providerDefinitions'
> & {
  provider?: ReturnType<D['createProvider']> | P;
  providerDefinitions: readonly D[];
};

/**
 * Overlay the assembled command modules, pack tools, and pack subagents onto the shell's session options.
 * The injected pre-built-session path gets command modules only (its session already owns its tools); the
 * standard construction path also receives the additive pack tools and — via the framework's
 * `agentDefinitions` injection seam (owner Decision 2) — the merged pack subagents, so a
 * pack's subagents actually reach the runtime instead of being inert material. `agentDefinitions` is left
 * UNSET when no pack contributes one, so the framework's own built-ins + discovery are unchanged.
 *
 * The default preset's `permissionMode` is applied only when the shell left it unset.
 */
function overlaySessionOptions(
  base: TInteractiveSessionOptions,
  materials: IOverlayMaterials,
): TInteractiveSessionOptions {
  const provider = base.provider ?? materials.provider;
  // A managed provider passes through: the session admits its turns only through the durable journal.
  // What it must not do is lose its turns, unnoticed, to a different provider the shell supplied.
  if (
    materials.provider !== undefined &&
    isManagedRunProvider(materials.provider) &&
    provider !== materials.provider
  )
    throw new ManagedRunUnavailableError(
      materials.provider.name,
      'the session options supply a different provider',
    );
  const providerErrorGuidance = base.providerErrorGuidance ?? materials.providerErrorGuidance;
  const promptFileReferenceTag = base.promptFileReferenceTag ?? materials.promptFileReferenceTag;
  const modelCommandToolPrefix = base.modelCommandToolPrefix ?? materials.modelCommandToolPrefix;
  const subagentHookEnvironmentNames =
    base.subagentHookEnvironmentNames ?? materials.subagentHookEnvironmentNames;
  const observerFailureWarningCode =
    base.observerFailureWarningCode ?? materials.observerFailureWarningCode;
  const permissionModeOverlay =
    base.permissionMode === undefined && materials.defaultPermissionMode !== undefined
      ? { permissionMode: materials.defaultPermissionMode }
      : {};
  // The shell may hand in a selection it has ALREADY narrowed — the configured shell applies its preset's
  // enabled/disabledCommandModules delta to the merged `base ⊕ packs` superset before calling the seam
  // (the spec's composition order: the merge widens, the preset delta narrows). Overwriting it here would
  // silently undo that narrowing, so the assembled set is overlaid only when the caller left it unset —
  // the same "only when the shell left it unset" rule `permissionMode` already follows.
  const commandModules = base.commandModules ?? materials.commandModules;
  // MERGED into the shell's bag, never substituted for it. The shell wires its own adapters
  // there (remote control, process, settings) and the registry stands beside them; replacing the bag
  // would silently drop capabilities this assembler knows nothing about. Both arms get it — an
  // injected session is exactly the embedded-host case the item is about.
  const commandHostAdapters: ICommandHostAdapters = {
    ...base.commandHostAdapters,
    presetRegistry: materials.presetRegistry,
  };

  if ('session' in base) {
    if (provider !== undefined && isManagedRunProvider(provider))
      throw new ManagedRunUnavailableError(
        provider.name,
        "a pre-built session's options carry only a model-step provider",
      );
    return {
      ...base,
      provider,
      ...(providerErrorGuidance !== undefined ? { providerErrorGuidance } : {}),
      ...(promptFileReferenceTag !== undefined ? { promptFileReferenceTag } : {}),
      ...(modelCommandToolPrefix !== undefined ? { modelCommandToolPrefix } : {}),
      ...(subagentHookEnvironmentNames !== undefined ? { subagentHookEnvironmentNames } : {}),
      ...(observerFailureWarningCode !== undefined ? { observerFailureWarningCode } : {}),
      commandModules,
      commandHostAdapters,
      ...permissionModeOverlay,
    };
  }

  if (provider === undefined) {
    throw new Error(
      'assembleProduct: no provider available — the profile carried neither `providerSettings` nor an injected `provider`, and the session options supplied none.',
    );
  }

  return {
    ...base,
    provider,
    ...(providerErrorGuidance !== undefined ? { providerErrorGuidance } : {}),
    ...(promptFileReferenceTag !== undefined ? { promptFileReferenceTag } : {}),
    ...(modelCommandToolPrefix !== undefined ? { modelCommandToolPrefix } : {}),
    ...(subagentHookEnvironmentNames !== undefined ? { subagentHookEnvironmentNames } : {}),
    ...(observerFailureWarningCode !== undefined ? { observerFailureWarningCode } : {}),
    commandModules,
    commandHostAdapters,
    additionalTools: [
      ...(base.additionalTools ?? []),
      ...(materials.tools as readonly IToolWithEventService[]),
    ],
    ...(materials.subagents.length > 0 ? { agentDefinitions: materials.subagents } : {}),
    ...permissionModeOverlay,
  };
}

/**
 * The single product-composition function — a PURE, deterministic, IO-free fold over `IProductProfile`.
 *
 * `assembleProduct` is a **peer** of the repo's already-blessed pure folds (`resolvePreset`,
 * `mergeSettings`, `mergeCapabilityPacks`): it reads only its argument, calls only pure sub-folds and the
 * framework's runtime-construction seam, and hard-codes **no** product's choices — there is ZERO
 * product-specific branching (no `if (profile.id === '…')` ever). Everything product-specific arrives as
 * `profile` DATA. This property is what makes the `agent-product` carve-out from the "no shared
 * product factory" rule safe; its three parts (dependency-graph neutrality, purity/no-IO, no
 * product-name conditionals) are stated in this package's SPEC.md, "The pure-fold property".
 *
 * What it does:
 * 1. Builds a PER-CALL instance-scoped preset registry over `profile.presets` — or adopts the
 *    instance the caller already built and handed in as `profile.presetRegistry`. Either way it
 *    never mutates the `preset` subpath's module-level `externalPresets` global, so two products in one process do
 *    not share one registry and repeat calls do not accumulate. `defaultPresetId` is resolved over that
 *    registry with `profile.presetContext`, so the product's `defaultPreset` is the caller's resolution.
 * 2. Merges the additive capability packs onto `profile.baseCommandModules` via `mergeCapabilityPacks`
 *    (base ⊕ packs, with a rejection channel — never a silent override).
 * 3. Constructs the provider from `profile.providerDefinitions` + the shell's already-resolved
 *    `profile.providerSettings` (owner Decision 1) via agent-core's pure `createProviderFromConfig`; an
 *    injected `profile.provider` overrides it.
 * 4. Produces `buildRuntimeOptions`/`buildRuntime`, which DELEGATE runtime construction to
 *    `agent-framework`'s `buildRuntimeSession` seam (the SSOT for runtime assembly) — never re-implementing runtime
 *    assembly — overlaying the assembled modules, pack tools, and pack subagents (`agentDefinitions`).
 *
 * Settings/args/env resolution and concrete transports/presentation stay in the shell; `assembleProduct`
 * receives already-resolved data and returns neutral materials the shell binds its own transport over.
 */
export function assembleProduct<
  D extends TProviderDefinition = IProviderDefinition,
  P extends TExecutionProvider = ReturnType<D['createProvider']>,
>(
  profile: Omit<IProductProfile<TExecutionProvider>, 'providerDefinitions' | 'provider'> & {
    providerDefinitions: readonly D[];
    provider?: P;
  },
): TAssembledForDefinitions<D, P> {
  // (1) Per-call instance-scoped preset registry — pure w.r.t. process state. A caller that had to
  // resolve a preset BEFORE it could build this profile (a preset can carry the `model`/`agentName` the
  // profile is constructed from) hands its own instance in as `presetRegistry`; the assembler then uses
  // THAT one rather than building a second, equivalent registry, so there is exactly one resolution path.
  // Either way the registry is instance-scoped — no module-level state is read or mutated.
  const presets = profile.presetRegistry ?? createPresetRegistry(profile.presets ?? []);
  const defaultPreset: IResolvedPresetOptions | undefined =
    profile.defaultPresetId !== undefined
      ? presets.resolvePreset(profile.defaultPresetId, profile.presetContext)
      : undefined;

  // (2) Additive capability merge — base ⊕ packs, deterministic, with a rejection channel.
  const { merged, acceptedPacks, rejected, rejectedPacks } = mergeCapabilityPacks(
    profile.baseCommandModules ?? [],
    profile.packs ?? [],
  );

  // (3) Provider construction — IN-KERNEL, from the profile's definitions + the shell's ALREADY-RESOLVED
  // settings (owner Decision 1). `createProviderFromConfig` is a pure `config → IAIProvider` factory that
  // lives in `@robota-sdk/agent-core`, an ALLOWED dependency layer,
  // so this reads no fs/env and the fold stays pure. An injected `profile.provider` wins (advanced/test
  // override, e.g. `--session-log` replay); with neither, no provider is constructed and the consumer
  // supplies one in the `buildRuntime` session options (the Mode A shape).
  const provider =
    profile.provider ??
    (profile.providerSettings !== undefined
      ? createProviderFromConfig(profile.providerSettings, profile.providerDefinitions)
      : undefined);

  // (4) The runtime-construction delegate — DELEGATES to the framework seam, never re-implements.
  const buildRuntimeOptions = (input: IBuildRuntimeInput): TInteractiveSessionOptions =>
    overlaySessionOptions(input.session, {
      provider,
      providerErrorGuidance: profile.providerErrorGuidance,
      promptFileReferenceTag: profile.promptFileReferenceTag,
      modelCommandToolPrefix: profile.modelCommandToolPrefix,
      subagentHookEnvironmentNames: profile.subagentHookEnvironmentNames,
      observerFailureWarningCode: profile.observerFailureWarningCode,
      commandModules: merged.commandModules,
      tools: merged.tools,
      subagents: merged.subagents,
      defaultPermissionMode: defaultPreset?.permissionMode,
      // The instance registry reaches the SESSION through the host-adapter bag, so
      // `/preset` discovers through the same presets this product resolved with. It was already
      // assembled here and surfaced on the product; what was missing was the last hop, which is why
      // `/preset` read a module global and why two products in one process shared one mutable list.
      presetRegistry: presets,
    });

  return {
    id: profile.id,
    ...(profile.agentName !== undefined ? { agentName: profile.agentName } : {}),
    ...(profile.version !== undefined ? { version: profile.version } : {}),
    ...(provider !== undefined ? { provider } : {}),
    providerDefinitions: profile.providerDefinitions,
    commandModules: merged.commandModules,
    tools: merged.tools,
    subagents: merged.subagents,
    acceptedPacks,
    rejectedCapabilities: rejected,
    rejectedPacks,
    presets,
    resolvePreset: (id, context) => presets.resolvePreset(id, context),
    ...(profile.defaultPresetId !== undefined ? { defaultPresetId: profile.defaultPresetId } : {}),
    ...(defaultPreset !== undefined ? { defaultPreset } : {}),
    backgroundTaskRunners: profile.backgroundTaskRunners ?? [],
    ...(profile.subagentRunnerFactory !== undefined
      ? { subagentRunnerFactory: profile.subagentRunnerFactory }
      : {}),
    ...(profile.transports !== undefined
      ? {
          transports:
            typeof profile.transports === 'function' ? profile.transports() : profile.transports,
        }
      : {}),
    buildRuntimeOptions,
    buildRuntime: (input) => buildRuntimeSession(buildRuntimeOptions(input)),
  };
}
