import * as NodeLock from '@robota-sdk/agent-os/node-lock';
import { describe, expect, it } from 'vitest';

import * as MainEntry from '../index.js';
import * as NodeEntry from '../node.js';

/**
 * The main entry is platform-neutral (ARCHITECTURE.md "Runtime platforms"); what needs a Node host
 * is on `./node`. The platform gate bundles the main entry and fails on a Node reach; this pins
 * which side each export is on, so a move back is a visible test failure.
 */
describe('session entry surfaces', () => {
  const nodeOnly = [
    'NodeSessionStore',
    'NodeSessionLogSink',
    'NodeSessionLogSource',
    'NodeExternalPayloadSource',
    'NodeToolResultSpillStore',
    'ToolResultSpillError',
    'NodePromptHistoryFile',
    'DEFAULT_PROMPT_HISTORY_BLOCK_BYTES',
    'parsePromptHistoryLine',
    'createNodeWorkspacePathResolver',
    'registerProcessExitFlush',
    'StoredSessionRecords',
    'StoredLines',
    'StoredPayloads',
    'sessionSealingOf',
    'sealStoredSessionBytes',
    'sealSessionLogText',
    'migrateNodeSessionStore',
    'migrateSessionLogDirectory',
    'compactPromptHistoryFile',
    // Passed on from `@robota-sdk/agent-os/node-lock` for a host that must not depend on it itself.
    'createProcessScopedDirectory',
    'createProcessOperationLock',
  ];

  it.each(nodeOnly)('%s is on ./node and not on the main entry', (name) => {
    expect(Object.keys(NodeEntry)).toContain(name);
    expect(Object.keys(MainEntry)).not.toContain(name);
  });

  it('passes on from the lock primitive only what a host imports through this entry', () => {
    const passedOn = Object.keys(NodeLock).filter((name) => name in NodeEntry);
    expect(passedOn.sort()).toEqual(['createProcessOperationLock', 'createProcessScopedDirectory']);
  });

  it('keeps the session, its ports and the log helpers on the main entry', () => {
    for (const name of [
      'Session',
      'PermissionEnforcer',
      'CompactionOrchestrator',
      'FileSessionLogger',
      'createSessionLogExternalPayloadReference',
      'resolveSessionLogExternalPayloads',
      'loadSessionLogEntries',
      'loadSessionForUpdate',
      'SealedSessionUnreadableError',
      'SessionClaimedError',
    ]) {
      expect(Object.keys(MainEntry)).toContain(name);
    }
  });
});
