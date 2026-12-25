import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, onTestFinished, vi } from 'vitest';

import { openPreparedOwnerLink } from '@robota-sdk/agent-local-host';
import { openSecureAttach } from '../secure-attach-client.js';

import type { IOwnerHandover } from '@robota-sdk/agent-keyring';
import type { IOwnerRuntimeLinkClient, IRuntimeCustodyState, TOwnerControlResult } from '@robota-sdk/agent-transport/link';

vi.mock('@robota-sdk/agent-local-host', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-local-host')>()),
  openPreparedOwnerLink: vi.fn(),
  SecureWorkspaceRootFence: class {
    proof() { return { tag: 'fixture', generation: 1, trustTag: 'untrusted' }; }
    assertCurrent() {}
    close() {}
  },
}));

it('binds owner decisions to the driver returned by this exact link and signals closure', async () => {
  let finishClose!: () => void;
  let custodyChanged!: (state: IRuntimeCustodyState) => void;
  const closed = new Promise<void>((resolve) => { finishClose = resolve; });
  const question = vi.fn(async () => ({ kind: 'open' as const }));
  const cancelQuestion = vi.fn(async () => undefined);
  const openAccepted = vi.fn(async () => undefined);
  const link: IOwnerRuntimeLinkClient = {
    standing: 'owner',
    binding: { runtimeId: 'runtime', generation: 'generation' },
    instancePublicKey: new Uint8Array(),
    custody: { unlocked: true, certified: true },
    onCustody: (listener) => { custodyChanged = listener; return () => undefined; },
    installTrustRoot: async () => undefined,
    unlock: async () => 'verified',
    lock: async () => undefined,
    question,
    cancelQuestion,
    openAccepted,
    control: async (request): Promise<TOwnerControlResult> => {
      if (request.command === 'workspace-root-proof') return { status: 'root-proof', tag: 'fixture', generation: 1, trustTag: 'untrusted' };
      return { status: 'attached', driverId: 'attach:exact' };
    },
    session: { send: vi.fn(), onMessage: () => () => undefined },
    closed,
    revokeToCleanup: vi.fn(),
    close: finishClose,
  };
  vi.mocked(openPreparedOwnerLink).mockResolvedValue({ link, grantNeeded: true });
  const root = mkdtempSync(join(tmpdir(), 'owner-decisions-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const attach = await openSecureAttach({ root, workspace: root, brokerEndpoint: join(root, 'broker'),
    id: 'runtime', generation: 'generation', mode: 'drive', handover: {} as IOwnerHandover });
  const owner = attach.ownerSessions;
  expect(owner).toBeDefined();
  if (owner === undefined) throw new Error('Missing owner-only decisions');
  expect(await owner.directory.question('session_target')).toEqual({ kind: 'open' });
  await owner.directory.cancelQuestion();
  await owner.directory.openAccepted('session_target', 'ab'.repeat(32), 'question-1');
  expect(question).toHaveBeenCalledExactlyOnceWith('session_target');
  expect(cancelQuestion).toHaveBeenCalledOnce();
  expect(link.session.send).not.toHaveBeenCalled();
  const invalidated = vi.fn();
  owner.onInvalidate(invalidated);
  custodyChanged({ unlocked: true, certified: true });
  expect(invalidated).toHaveBeenCalledOnce();
  expect(openAccepted).toHaveBeenCalledExactlyOnceWith('attach:exact', 'session_target', 'ab'.repeat(32), 'question-1');
  invalidated.mockClear();
  cancelQuestion.mockRejectedValueOnce(new Error('cancel refused'));
  await expect(owner.directory.cancelQuestion()).rejects.toThrow('cancel refused');
  // The invalidation follows the link's closure, and was attached to it before this wait.
  await closed;
  expect(invalidated).toHaveBeenCalledOnce();
});
