import { ArtifactLockedError } from '@robota-sdk/agent-core';
import { createTestArtifactSealer } from '@robota-sdk/agent-core/testing';
import { expect, it } from 'vitest';

import { sealStoredPayloadBytes, storedPayloadMigrationState } from '../stored-append-lines.js';
import { sealStoredSessionBytes, storedSessionMigrationState } from '../stored-session-codec.js';

it('requires matching kind and owner for both session records and log sidecars', () => {
  const sealer = createTestArtifactSealer();
  const bytes = new TextEncoder().encode('fixture');
  const record = sealStoredSessionBytes('one', bytes, sealer);
  const payload = sealStoredPayloadBytes(bytes, 'one', sealer);

  expect(storedSessionMigrationState('one', record, sealer)).toBe('sealed');
  expect(storedPayloadMigrationState(payload, 'one', sealer)).toBe('sealed');
  expect(storedSessionMigrationState('one', payload, sealer)).toBe('does-not-open');
  expect(storedPayloadMigrationState(record, 'one', sealer)).toBe('does-not-open');
  expect(storedSessionMigrationState('two', record, sealer)).toBe('does-not-open');
  expect(storedPayloadMigrationState(payload, 'two', sealer)).toBe('does-not-open');

  sealer.lock();
  expect(() => storedSessionMigrationState('one', record, sealer)).toThrow(ArtifactLockedError);
  expect(() => storedPayloadMigrationState(payload, 'one', sealer)).toThrow(ArtifactLockedError);
});
