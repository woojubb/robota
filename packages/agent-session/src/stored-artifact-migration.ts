import {
  isArtifactLockedError,
  isCurrentSealedArtifactBytes,
  isSealedArtifactBytes,
} from '@robota-sdk/agent-core';

import type { IArtifactContext, IArtifactSealer } from '@robota-sdk/agent-core';

export type TStoredArtifactMigrationState = 'plain' | 'sealed' | 'does-not-open' | 'newer-format';

/** Only a successful open for this artifact kind and owner proves a migration is complete. */
export function storedArtifactMigrationState(
  stored: Uint8Array,
  context: IArtifactContext,
  sealer: IArtifactSealer,
): TStoredArtifactMigrationState {
  if (!isSealedArtifactBytes(stored)) return 'plain';
  if (!isCurrentSealedArtifactBytes(stored)) return 'newer-format';
  let plain: Uint8Array;
  try {
    plain = sealer.openBytes(stored, context);
  } catch (error) {
    if (isArtifactLockedError(error)) throw error;
    return 'does-not-open';
  }
  plain.fill(0);
  return 'sealed';
}
