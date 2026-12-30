import {
  isImageGenerationProvider,
  isVideoGenerationProvider,
  type IImageGenerationProvider,
  type IVideoGenerationProvider,
} from '../interfaces/media-provider.js';
import type { TEnvResolver } from '../utils/env-resolver.js';

import type {
  IMediaProviderConfig,
  IMediaProviderDefinition,
} from '../interfaces/media-provider-definition.js';

export type TMediaCredentialResolution =
  | { readonly ok: true; readonly config: IMediaProviderConfig }
  | { readonly ok: false; readonly missing: readonly string[] };

export interface IMediaProviderOverrides {
  readonly imageCapableModels?: readonly string[];
  readonly baseUrl?: string;
}

function firstResolved(
  names: readonly string[] | undefined,
  resolve: TEnvResolver,
): string | undefined {
  for (const name of names ?? []) {
    const value = resolve(name);
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

export function resolveMediaProviderConfig(
  definition: IMediaProviderDefinition,
  overrides: IMediaProviderOverrides = {},
  resolve: TEnvResolver,
): TMediaCredentialResolution {
  const requirement = definition.credentialRequirement;
  const baseUrl =
    overrides.baseUrl ??
    firstResolved(requirement?.baseUrlEnvVars, resolve) ??
    definition.defaults?.baseUrl;

  const credential = firstResolved(requirement?.credentialEnvVars, resolve);
  const missing: string[] = [];
  if (requirement && credential === undefined) missing.push(...requirement.credentialEnvVars);
  if (requirement?.requiresBaseUrl === true && baseUrl === undefined) {
    missing.push(...(requirement.baseUrlEnvVars ?? []));
  }
  if (missing.length > 0) return { ok: false, missing };

  return {
    ok: true,
    config: {
      ...(credential !== undefined ? { credential } : {}),
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(overrides.imageCapableModels !== undefined
        ? { imageCapableModels: overrides.imageCapableModels }
        : {}),
    },
  };
}

function createMediaProvider<T extends object>(
  definition: IMediaProviderDefinition,
  overrides: IMediaProviderOverrides,
  resolve: TEnvResolver,
  create: ((options: IMediaProviderConfig) => T) | undefined,
  accepts: (candidate: object) => candidate is T,
): T | undefined {
  if (!create) return undefined;
  const resolved = resolveMediaProviderConfig(definition, overrides, resolve);
  if (!resolved.ok) return undefined;
  try {
    const provider = create.call(definition, resolved.config);
    return accepts(provider) ? provider : undefined;
  } catch {
    // allow-fallback: the owning node reports provider availability with a typed validation error.
    return undefined;
  }
}

export function createImageProviderFromDefinition(
  definition: IMediaProviderDefinition,
  overrides: IMediaProviderOverrides = {},
  resolve: TEnvResolver,
): IImageGenerationProvider | undefined {
  return createMediaProvider(
    definition,
    overrides,
    resolve,
    definition.createImageProvider,
    isImageGenerationProvider,
  );
}

export function createVideoProviderFromDefinition(
  definition: IMediaProviderDefinition,
  overrides: IMediaProviderOverrides = {},
  resolve: TEnvResolver,
): IVideoGenerationProvider | undefined {
  return createMediaProvider(
    definition,
    overrides,
    resolve,
    definition.createVideoProvider,
    isVideoGenerationProvider,
  );
}
