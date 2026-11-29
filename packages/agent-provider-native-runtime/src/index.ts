/**
 * Private managed-run provider for a pinned local native agent runtime. Node only, never published:
 * a local host composes it into its own provider registry.
 */
export {
  NativeRuntimeProvider,
  type INativeQuery,
  type INativeRuntimeDependencies,
  type INativeRuntimeProviderOptions,
} from './native-runtime-provider.js';
export {
  createNativeRuntimeProviderDefinition,
  NATIVE_RUNTIME_PROVIDER_TYPE,
} from './provider-definition.js';
export {
  PINNED_NATIVE_RUNTIME,
  resolvePinnedExecutable,
  type IVerifiedExecutable,
} from './native-executable.js';
export { NATIVE_CALL_ID_META_KEY } from './host-tool-server.js';
export { type TNativeNetwork } from './native-process.js';
