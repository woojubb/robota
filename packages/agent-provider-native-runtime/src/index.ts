/**
 * Private managed-run provider for a pinned local native agent runtime. Node only, never published:
 * a local host composes it into its own provider registry, and the runtime itself is installed into
 * an owner-local root outside the repository.
 */
export {
  NativeRuntimeProvider,
  type INativeRuntimeDependencies,
  type INativeRuntimeProviderOptions,
} from './native-runtime-provider.js';
export {
  createNativeRuntimeProviderDefinition,
  NATIVE_RUNTIME_PROVIDER_TYPE,
  NATIVE_RUNTIME_LOOPBACK_ENDPOINT_ENV,
  NATIVE_RUNTIME_LOOPBACK_TOKEN_ENV,
} from './provider-definition.js';
export { PINNED_NATIVE_RUNTIME, type IVerifiedExecutable } from './native-executable.js';
export {
  INSTALL_COMMAND,
  loadNativeRuntime,
  verifyInstallRoot,
  type INativeRuntime,
} from './native-root.js';
export { NATIVE_CALL_ID_META_KEY } from './host-tool-server.js';
export { type TNativeNetwork } from './native-process.js';
export type { INativeQuery, IToolServerModule } from './native-sdk.js';
