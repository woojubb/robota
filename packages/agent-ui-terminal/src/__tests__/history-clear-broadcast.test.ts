/**
 * The TUI transcript follows the broadcast `history_cleared` event.
 *
 * Final carrier (spec decision): `conversation-history-cleared` becomes a BROADCAST session event,
 * so a clear performed by ANY surface (a co-driving remote `/clear`, or any host-side
 * `clearConversationHistory()` call) refreshes every attached transcript — without the broadcast
 * the TUI would only clear from its OWN command result, so a remote clear would leave it stale.
 *
 * Runs the REAL TuiInteractionChannel over a real InteractiveSession (scripted provider) — no
 * command-result path involved: the mutation alone must drive the transcript refresh.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSystemMessage, messageToHistoryEntry } from '@robota-sdk/agent-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { TuiInteractionChannel } from '../TuiInteractionChannel.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

const testHost = createTestFrameworkHost();

describe('history_cleared broadcast clears the TUI transcript', () => {
  let cwd: string;
  let channel: TuiInteractionChannel | undefined;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'agent-test-history-clear-'));
  });

  afterEach(async () => {
    await channel?.stop();
    channel = undefined;
    rmSync(cwd, { recursive: true, force: true });
  });

  it('a host-side conversation clear empties the transcript without any command-result path', async () => {
    const scripted = createScriptedProvider([{ text: 'unused in this test' }]);
    channel = new TuiInteractionChannel({
      host: testHost,
      cwd,
      provider: scripted.provider,
      model: 'scripted-model',
    });
    await channel.start();
    await channel.whenSessionReady();

    channel.stateManager.addEntry(messageToHistoryEntry(createSystemMessage('stale entry')));
    expect(channel.stateManager.history.length).toBeGreaterThan(0);

    // The HOST mutation (what a co-driving remote /clear ultimately executes) — the broadcast
    // `history_cleared` event is the ONLY carrier that can refresh this surface's transcript.
    channel.getSession().clearConversationHistory();

    expect(channel.stateManager.history).toEqual([]);
  });
});
