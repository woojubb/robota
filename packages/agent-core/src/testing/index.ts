/**
 * @robota-sdk/agent-core/testing — test-only fixtures.
 *
 * The deterministic scripted provider SSOT. Never import this from runtime code; it is consumed by
 * functional tests and re-exported by higher-layer `./testing` subpaths.
 */

export { createScriptedProvider } from './scripted-provider.js';
export type { IScriptedProvider, TScriptedTurn } from './scripted-provider.js';

export {
  createScriptedManagedProvider,
  managedFinalReply,
  managedToolFrame,
  managedTurnInput,
} from './scripted-managed-provider.js';
export type {
  IScriptedManagedProvider,
  IScriptedManagedProviderOptions,
  TManagedRunStep,
  TManagedStep,
  TManagedViolation,
} from './scripted-managed-provider.js';
export { createManagedRunHarness } from './managed-run-harness.js';
export { MANAGED_PROVIDER_CONFORMANCE } from './managed-provider-conformance.js';
export type { IManagedConformanceCase } from './managed-provider-conformance.js';

export { createRecordingProvider, createReplayProvider } from './cassette-provider.js';
export type {
  ICassette,
  ICassetteInteraction,
  IRecordingProviderOptions,
  IReplayProviderOptions,
} from './cassette-provider.js';

// The shared tool-schema-projection fixture set, so every provider's conformance test
// exercises the same shapes agent-core's own projector tests do.
export { loadToolSchemaProjectionFixtures } from './tool-schema-projection-fixtures.js';
export type { IToolSchemaProjectionFixtures } from './tool-schema-projection-fixtures.js';

// An in-memory IArtifactSealer for the tests of packages that write sealed artifacts, so they need no keyring.
export { createTestArtifactSealer, openTestWriteGrant } from './artifact-sealer-double.js';
export type {
  IArtifactSealerDouble,
  IArtifactSealerDoubleOptions,
} from './artifact-sealer-double.js';

// Process-scoped directories as another run left them, owner record included, for host sweep tests.
export {
  goneProcessOwner,
  leaveProcessScopedDirectory,
} from './process-scoped-directory-fixture.js';

// Process markers as another process left them, for tests of a store or a command that meets one.
export { leaveProcessMarker } from './process-marker-fixture.js';

// The child-session policy only ever turns on in a product process; a test that turned it on turns it
// back off, so the next test starts as a plain process does.
export { resetChildSessionPolicy as resetChildSessionsForTesting } from '../utils/child-session.js';
