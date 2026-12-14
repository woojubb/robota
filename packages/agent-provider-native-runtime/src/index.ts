/**
 * Private managed-run provider for a pinned local native agent runtime. Node only, never published:
 * a local host composes it into its own provider registry, and the runtime itself is installed into
 * an owner-local root outside the repository.
 */
export {
  createNativeRuntimeProviderDefinition,
  NATIVE_RUNTIME_PROVIDER_TYPE,
  type INativeRuntimeDefinitionOptions,
  type INativeRuntimeLoopbackFixture,
} from './provider-definition.js';
