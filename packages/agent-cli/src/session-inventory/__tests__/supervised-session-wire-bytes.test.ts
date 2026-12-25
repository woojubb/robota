import { ensurePrivateDirectory } from '@robota-sdk/agent-local-host';
import { createSupervisedTestRoot, replyOf, startControlEndpoint } from '@robota-sdk/agent-local-host/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  connectSupervisedDaemon,
  getVerifiedSupervisedPr,
  linkSupervisedPr,
  listSupervisedExternalEvents,
  listSupervisedSessions,
  renameSupervisedSession,
  revokeSupervisedExternalEventGrant,
  unlinkSupervisedPr,
} from '../supervised-session-control.js';

const ID = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
const PR = 'https://github.com/team/repo/pull/123';

const REPLIES: Readonly<Record<string, Record<string, unknown>>> = {
  rename: { status: 'renamed' },
  'link-pr': { status: 'linked' },
  'unlink-pr': { status: 'unlinked' },
  status: { status: 'running' },
  connect: { status: 'connected', url: 'ws://127.0.0.1:43127' },
  'events-list': { status: 'events', grants: [] },
  'events-revoke': { status: 'revoked' },
};

// Time stands still: no request here ends because the machine was slow to answer it.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * The product's clients write the request lines a running endpoint reads, byte for byte, so an
 * endpoint of an earlier build keeps understanding them. A recording endpoint answers in place of a
 * runtime, and the lines are what each client wrote.
 */
it('writes exactly one request line per command, with its product field after the generation', async () => {
  const { root, remove } = createSupervisedTestRoot();
  ensurePrivateDirectory(root);
  const endpoint = await startControlEndpoint({
    root,
    id: ID,
    answer: ({ command }, { id, generation }) => replyOf(id, generation, REPLIES[String(command)]!),
  });
  const line = (command: string, field = ''): string =>
    `{"command":"${command}","id":"${ID}","generation":"${endpoint.generation}"${field}}`;
  try {
    await renameSupervisedSession(ID, 'Evening review', root);
    await linkSupervisedPr(ID, PR, root);
    await unlinkSupervisedPr(ID, root);
    await getVerifiedSupervisedPr(ID, root);
    await connectSupervisedDaemon(ID, root);
    await listSupervisedExternalEvents(ID, root);
    await revokeSupervisedExternalEventGrant(ID, 'grant-1', root);
    await listSupervisedSessions(root);
    expect(endpoint.lines).toEqual([
      line('rename', ',"name":"Evening review"'),
      line('link-pr', `,"url":"${PR}"`),
      line('unlink-pr'),
      line('status'),
      line('connect'),
      line('events-list'),
      line('events-revoke', ',"grantId":"grant-1"'),
      line('status'),
    ]);
  } finally {
    await endpoint.close();
    remove();
  }
});
