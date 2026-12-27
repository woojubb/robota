import type { TExecutionProvider } from './managed-provider';
import type { IAIProvider } from './provider';
import type { IProviderNativeWebToolRequest } from './provider-capabilities';
import type { TUniversalValue } from './types';

/** A serializable name of a host-held credential, never the credential itself. */
export type TProviderCredentialReference = { readonly service: string; readonly account: string };
export type TProviderCredentialResolver = (
  config: IProviderDefinitionConfig,
) => Promise<IProviderDefinitionConfig>;

export interface IProviderDefinitionConfig {
  name: string;
  model: string;
  apiKey?: string;
  /**
   * Name of the environment variable `apiKey` was resolved FROM, when the stored settings value
   * was a `$ENV:` reference. Config loading resolves such a reference into the secret
   * itself, which is correct for an in-process provider and wrong for anything that has to
   * SERIALIZE the config — the resolved value then crosses a boundary the credential's owner
   * never opted into. Keeping the variable name lets a serializing caller carry the reference and
   * leave the secret behind; `ISerializableProviderProfile` already declares the same field, and
   * `resolveProfileApiKey` already reads it.
   *
   * Distinct from `sourceEnvVar`, which is set only for a synthesized `'env-default'` config.
   */
  apiKeyEnv?: string;
  /** Retained after host resolution so serialization can omit the resolved secret. */
  apiKeyRef?: TProviderCredentialReference;
  baseURL?: string;
  timeout?: number;
  options?: Record<string, TUniversalValue>;
  /**
   * Resolution origin. `'env-default'` means no settings profile existed and the config
   * was synthesized from a provider definition's defaults because its `$ENV:` apiKey
   * reference resolved — callers surface a startup notice for this case.
   */
  source?: 'env-default';
  /**
   * Name of the environment variable the env-default key was resolved from
   * (set only when `source` is `'env-default'`) — lets callers name the variable in the
   * startup notice without exposing the key value.
   */
  sourceEnvVar?: string;
}

export interface IProviderProfileDefaults {
  model?: string;
  apiKey?: string;
  baseURL?: string;
  timeout?: number;
  options?: Record<string, TUniversalValue>;
}

export interface IProviderProfileConfig {
  type?: string;
  model?: string;
  apiKey?: string;
  apiKeyRef?: TProviderCredentialReference;
  baseURL?: string;
  timeout?: number;
  options?: Record<string, TUniversalValue>;
}

export interface IProviderProbeResult {
  ok: boolean;
  message: string;
  models?: string[];
}

export type TProviderCredentialField = 'apiKey';
export type TProviderSetupField = 'baseURL' | 'model' | TProviderCredentialField;
export type TProviderSetupHelpLinkKind = 'api-key' | 'console' | 'official';

export interface IProviderCredentialRequirement {
  anyOf: readonly TProviderCredentialField[];
  /**
   * `'reference'`: the profile names where the secret lives (an `$ENV:` variable or a host credential
   * reference) and never holds its text. Absent: a profile may hold the secret itself.
   */
  held?: 'reference';
  /** A fixed diagnostic lets setup reject known mismatches without passing secrets to callbacks. */
  incompatible?: {
    readonly environmentNames: readonly string[];
    readonly prefixes: readonly string[];
    readonly message: string;
  };
}

export interface IProviderSetupHelpLink {
  kind: TProviderSetupHelpLinkKind;
  label: string;
  url: string;
  sourceUrl?: string;
  lastVerifiedAt?: string;
}

export type TProviderModelLifecycle = 'active' | 'preview' | 'deprecated' | 'unavailable';

export type { TProviderModelCapability } from './provider-model-capability-kind';

/** A model a definition can name without asking its service. */
export interface IProviderModelCatalogEntry {
  id: string;
  displayName: string;
  /** Absent means active. */
  lifecycle?: TProviderModelLifecycle;
}

export interface IProviderSetupStepDefinition {
  key: TProviderSetupField;
  title: string;
  defaultValue?: string;
  required?: boolean;
  masked?: boolean;
  /** Omitted from ordinary setup; exposed when the user explicitly edits a profile. */
  editOnly?: boolean;
}

export type TProviderCategory = 'cloud-paid' | 'cloud-free' | 'local-free';

/**
 * Passive reachability declaration for diagnostics.
 *
 * The host and port a pre-session doctor may TCP-probe when a profile declares no `baseURL` and the
 * definition declares no `defaults.baseURL` — the case for vendors whose SDK embeds its endpoint. It
 * is deliberately not a URL and not part of `defaults`: nothing in setup, persistence or provider
 * construction reads it, so declaring it cannot switch an API surface or persist a base URL. It is
 * distinct from `probeProfile`, which is an active HTTP probe.
 */
export interface IProviderEndpoint {
  readonly host: string;
  readonly port: number;
}

export interface IProviderDefinition<P extends TExecutionProvider = IAIProvider> {
  type: string;
  aliases?: readonly string[];
  displayName?: string;
  description?: string;
  /** Billing/hosting category shown as a badge in provider selection UI. */
  category?: TProviderCategory;
  /** Available credential acquisition methods; concrete authorization belongs to the host. */
  connectionMethods?: readonly ('api-key' | 'browser')[];
  /**
   * The provider-hosted web tools a host may turn on by default through `options.nativeWebTools`,
   * answered for the profile being built and the environment its client reads, because they can
   * depend on where that profile connects. The host passes that environment: a platform-neutral
   * provider cannot read it for itself. Declaring a tool is the definition's judgment that a host may
   * switch it on without the profile asking. A tool left out, or an absent function, is no such
   * judgment: asking for it explicitly fails, is ignored, or is the caller's own choice, and the
   * provider's capabilities report whether it is on.
   */
  nativeWebTools?: (
    profile: Pick<IProviderDefinitionConfig, 'baseURL' | 'options'>,
    environment: Readonly<Record<string, string | undefined>>,
  ) => readonly (keyof IProviderNativeWebToolRequest)[];
  defaults?: IProviderProfileDefaults;
  /** Absent: the definition names no models, and a picker offers the profile's own model. */
  modelCatalog?: readonly IProviderModelCatalogEntry[];
  setupHelpLinks?: readonly IProviderSetupHelpLink[];
  setupSteps?: readonly IProviderSetupStepDefinition[];
  credentialRequirement?: IProviderCredentialRequirement;
  requiresApiKey?: boolean;
  /**
   * The environment variables this provider's client reads to decide where it connects or which
   * credential it sends, beyond its configuration (for example a base-URL variable the SDK falls
   * back to). A process that builds this provider from another process's configuration must see
   * the same values, or the credential goes somewhere its owner did not choose.
   */
  destinationEnvironment?: readonly string[];
  /**
   * The kind `createProvider` builds; absent means model-step. `createProviderFromConfig` refuses a
   * provider whose kind differs, so a composition root may filter definitions by this declaration
   * without building anything.
   */
  executionKind?: 'managed-run';
  createProvider: (config: IProviderDefinitionConfig) => P;
  probeProfile?: (profile: IProviderProfileConfig) => Promise<IProviderProbeResult>;
  /** Diagnostic-only reachability declaration; read by no setup, persistence or runtime path. */
  endpoint?: IProviderEndpoint;
}

/** A definition registry may contain both execution kinds. */
export type TProviderDefinition = IProviderDefinition<TExecutionProvider>;

export function findProviderDefinition<D extends TProviderDefinition>(
  definitions: readonly D[],
  type: string,
): D | undefined {
  return definitions.find(
    (definition) => definition.type === type || definition.aliases?.includes(type) === true,
  );
}

export function formatSupportedProviderTypes(definitions: readonly TProviderDefinition[]): string {
  return definitions
    .map((definition) => {
      if (!definition.aliases || definition.aliases.length === 0) {
        return definition.type;
      }
      const aliasLabel = definition.aliases.length === 1 ? 'alias' : 'aliases';
      return `${definition.type} (${aliasLabel}: ${definition.aliases.join(', ')})`;
    })
    .join(', ');
}

export function getProviderCredentialRequirement(
  definition: TProviderDefinition | undefined,
): IProviderCredentialRequirement | undefined {
  if (definition?.credentialRequirement !== undefined) {
    return definition.credentialRequirement;
  }
  if (definition?.requiresApiKey === true) {
    return { anyOf: ['apiKey'] };
  }
  return undefined;
}

export function getIncompatibleCredentialMessage(
  requirement: IProviderCredentialRequirement | undefined,
  apiKey: string | undefined,
  apiKeyEnv?: string,
): string | undefined {
  const rule = requirement?.incompatible;
  if (!rule) return undefined;
  const name = apiKeyEnv?.trim().toLowerCase();
  const key = apiKey?.trim().toLowerCase();
  if (
    (name && rule.environmentNames.some((entry) => entry.trim().toLowerCase() === name)) ||
    rule.prefixes.some((entry) => {
      // A token pasted as a variable name must not reach lookup callbacks or missing-key hints.
      const prefix = entry.trim().toLowerCase();
      return prefix !== '' && (key?.startsWith(prefix) || name?.startsWith(prefix));
    })
  ) {
    return rule.message;
  }
  return undefined;
}

/**
 * The one question every setup prompt, flag and settings write asks before it accepts a secret: must
 * the profile hold a reference to it rather than its text? True when the definition declares so or
 * when the host requires references for every definition (an organization policy).
 */
export function credentialMustBeReference(
  definition: TProviderDefinition | undefined,
  host?: { readonly requireReference?: boolean },
): boolean {
  return (
    host?.requireReference === true ||
    getProviderCredentialRequirement(definition)?.held === 'reference'
  );
}
