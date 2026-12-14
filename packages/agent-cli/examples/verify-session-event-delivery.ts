import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { InteractiveSession, createWorkspaceProjectMutation } from '@robota-sdk/agent-framework';
import { EditCheckpointStore } from '@robota-sdk/agent-framework/node';
import { createNodeHostSessionStore } from '@robota-sdk/agent-framework/node';
import { createOutboundDelivery, createSessionMessageHandler } from '@robota-sdk/agent-transport';

import { createSessionEventDeliveryProjectAccess } from './session-event-delivery-project-access.js';
import { createTestProductRuntime } from '../src/__tests__/helpers/product-runtime.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { TServerMessage } from '@robota-sdk/agent-transport';

const testHost = createTestFrameworkHost();

// Contained. Project mutation (the Write tool that produces edit checkpoints) is
// available only on Linux (project-relative-writer.ts refuses other hosts by design), so this
// scenario cannot run here. It says so explicitly instead of failing on a refusal it cannot influence.
if (process.platform !== 'linux') {
  console.log(
    JSON.stringify({
      notApplicable: true,
      reason: 'project mutation is Linux-only; checkpoint scenario skipped on this host',
      platform: process.platform,
    }),
  );
  process.exit(0);
}

function assertCondition(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function completeTurn(session: InteractiveSession, prompt: string): Promise<void> {
  const handle = await session.submit(prompt);
  await handle.completed;
}

async function main(): Promise<void> {
  const cwd = mkdtempSync(join(tmpdir(), 'session-event-delivery-'));
  const agentsPath = join(cwd, 'AGENTS.md');
  const editPath = join(cwd, 'event-delivery.txt');
  writeFileSync(agentsPath, '# Initial rules\n', 'utf8');
  const script = createScriptedProvider([
    {
      toolCalls: [{ name: 'Write', args: { filePath: editPath, content: 'first checkpoint' } }],
    },
    { text: 'first complete' },
    {
      toolCalls: [{ name: 'Write', args: { filePath: editPath, content: 'second checkpoint' } }],
    },
    { text: 'second complete' },
  ]);
  const productRuntime = createTestProductRuntime('test-product', { HOME: cwd });
  const projectAccess = await createSessionEventDeliveryProjectAccess(cwd, productRuntime);
  assertCondition(projectAccess.status === 'trusted', 'scenario project access was not trusted');
  const store = createNodeHostSessionStore(join(cwd, productRuntime.layout.projectStateDirectories.sessions), { sealing: 'plain' });
  const editCheckpointStore = new EditCheckpointStore({
    sealing: 'plain',
    authority: projectAccess.authority,
    mutation: createWorkspaceProjectMutation(projectAccess.authority, {
      status: 'approved',
      purpose: 'exercise checkpoint branch event delivery',
    }),
  });
  const session = new InteractiveSession({
    host: testHost,
    cwd,
    provider: script.provider,
    model: 'scripted-model',
    projectAccess,
    sessionStore: store,
    editCheckpointStore,
    permissionMode: 'acceptEdits',
    allowedTools: ['Write'],
  });
  const transcript: TServerMessage[] = [];
  const deliveryErrors: Array<{ message: string; event: string }> = [];
  const primary = createSessionMessageHandler({
    session,
    deliver: createOutboundDelivery(
      (message) => transcript.push(message),
      (error, event) => deliveryErrors.push({ message: error.message, event }),
    ),
  });
  let failureCleanup: (() => void) | undefined;
  let result: Record<string, unknown> | undefined;

  try {
    await session.setPlan('Deliver session events', ['emit', 'forward', 'render']);
    session.approvePlan();
    await completeTurn(session, 'create first checkpoint');
    writeFileSync(agentsPath, '# Refreshed rules\n', 'utf8');
    await completeTurn(session, 'create second checkpoint');
    const [first, second] = session.listEditCheckpoints();
    assertCondition(first !== undefined && second !== undefined, 'expected two checkpoints');

    const forcedFailures: Array<{ message: string; event: string }> = [];
    const failureCarrier = createSessionMessageHandler({
      session,
      deliver: createOutboundDelivery(
        (message) => {
          if (message.type === 'branch_event') throw new Error('forced protocol send failure');
        },
        (error, event) => forcedFailures.push({ message: error.message, event }),
      ),
    });
    failureCleanup = failureCarrier.cleanup;
    await session.forkCheckpointBranch(first.id);
    const forkOutcome = store.load(session.getSession().getSessionId());
    const forkRecord = forkOutcome.status === 'valid' ? forkOutcome.record : undefined;
    const forkFrame = transcript.findLast(
      (message) => message.type === 'branch_event' && message.event.kind === 'branch_forked',
    );
    const operationCommitted =
      forkFrame?.type === 'branch_event' &&
      forkRecord?.activeBranch?.checkpointId === forkFrame.event.checkpointId &&
      forkRecord.activeBranch.branchId === forkFrame.event.branchId;
    failureCleanup();
    failureCleanup = undefined;

    session.switchCheckpointBranch(second.id);
    const finalOutcome = store.load(session.getSession().getSessionId());
    const finalRecord = finalOutcome.status === 'valid' ? finalOutcome.record : undefined;
    const branchFrames = transcript.filter(
      (message): message is Extract<TServerMessage, { type: 'branch_event' }> =>
        message.type === 'branch_event',
    );
    const planFrames = transcript.filter(
      (message): message is Extract<TServerMessage, { type: 'plan_event' }> =>
        message.type === 'plan_event',
    );
    const contextFrames = transcript.filter(
      (message): message is Extract<TServerMessage, { type: 'context_file_refreshed' }> =>
        message.type === 'context_file_refreshed',
    );

    assertCondition(
      planFrames.map((frame) => frame.event.type).join(',') === 'plan_created,plan_approved',
      'plan lifecycle did not reach the protocol client',
    );
    assertCondition(
      contextFrames.length === 1,
      'context refresh did not reach the protocol client',
    );
    assertCondition(
      branchFrames.some((frame) => frame.event.kind === 'checkpoint_created') &&
        branchFrames.some((frame) => frame.event.kind === 'branch_forked') &&
        branchFrames.some((frame) => frame.event.kind === 'branch_switched'),
      'branch lifecycle was incomplete',
    );
    assertCondition(
      forcedFailures.length === 1,
      'forced send failure was not reported exactly once',
    );
    assertCondition(operationCommitted, 'fork was not committed before delivery failed');
    const lastBranch = branchFrames.at(-1)?.event;
    assertCondition(
      lastBranch?.kind === 'branch_switched' &&
        finalRecord?.activeBranch?.checkpointId === lastBranch.checkpointId &&
        finalRecord.activeBranch.branchId === lastBranch.branchId,
      'persisted active branch did not match the last successful operation',
    );
    assertCondition(deliveryErrors.length === 0, 'primary protocol delivery failed');

    result = {
      scenario: 'session-event-protocol-delivery',
      planEvents: planFrames.map((frame) => frame.event.type),
      contextRefreshFiles: contextFrames.map((frame) => frame.event.filePath.replace(cwd, '<cwd>')),
      branchEvents: branchFrames.map((frame) => ({
        kind: frame.event.kind,
        checkpointId: frame.event.checkpointId,
        branchId: frame.event.branchId,
      })),
      finalActiveBranch: finalRecord.activeBranch,
      deliveryFailure: { ...forcedFailures[0], operationCommitted },
    };
  } finally {
    failureCleanup?.();
    primary.cleanup();
    await session.shutdown();
    rmSync(cwd, { recursive: true, force: true });
  }

  assertCondition(result !== undefined, 'scenario did not produce a result');
  assertCondition(!existsSync(cwd), 'scenario cleanup did not remove its temporary directory');
  process.stdout.write(`${JSON.stringify({ ...result, cleanupRemoved: true })}\n`);
}

await main();
