/**
 * Runs one roundtable trial inside the worker: the participants are agent sessions seated with
 * `sessionParticipant`, the next speaker comes from `roundRobin()` or from an agent selector
 * (`runtimeSelector`), and every model request goes through the provider the worker hands out, which
 * relays it to the host. Free of task data, so the worker image carries it.
 */
import { realpathSync } from 'node:fs';

import { ConversationAgent, type IAIProvider } from '@robota-sdk/agent-core';
import {
  createRoundtable,
  MemoryConversationStore,
  roundRobin,
  type RunResult,
  type TurnSelector,
} from '@robota-sdk/agent-roundtable';
import { runtimeSelector } from '@robota-sdk/agent-roundtable-robota';
import { sessionParticipant } from '@robota-sdk/agent-roundtable-robota/session';
import { createNodeWorkspacePathResolver } from '@robota-sdk/agent-session/node';
import { createDefaultTools } from '@robota-sdk/agent-tools/defaults';

import type {
  IRoleInit,
  IRoundtableInit,
  IRoundtableReport,
  IWorkerInit,
} from './outcome-coding-protocol.js';

export interface IRoundtableRunInput {
  readonly init: IWorkerInit;
  readonly roundtable: IRoundtableInit;
  /** A fresh provider for one role, on its model: a provider instance may serve one participant only. */
  readonly providerFor: (role: IRoleInit) => IAIProvider;
  readonly signal: AbortSignal;
}

export interface IRoundtableRunResult {
  readonly completed: boolean;
  readonly interrupted: boolean;
  /** What the last speaker said. */
  readonly response: string;
  readonly toolCalls: number;
  readonly toolNames: readonly string[];
  readonly error?: string;
  readonly report: IRoundtableReport;
}

function reasonOf(result: RunResult): string | undefined {
  if (result.status === 'completed' || result.status === 'limited') return result.reason;
  if (result.status === 'failed') return result.message;
  return undefined;
}

export async function runRoundtableTrial(
  input: IRoundtableRunInput,
): Promise<IRoundtableRunResult> {
  const { init, roundtable } = input;
  const toolCallsByRole: Record<string, number> = {};
  const toolNames: string[] = [];
  const participants = roundtable.participants.map((role) => {
    toolCallsByRole[role.name] = 0;
    return sessionParticipant({
      id: role.name,
      description: role.description,
      runtime: { id: `eval/${role.name}`, version: '1' },
      createSessionOptions: () => ({
        cwd: init.projectDir,
        hookTypeExecutors: [],
        homeDirectory: init.homeDir,
        resolveInWorkspace: createNodeWorkspacePathResolver(init.projectDir),
        canonicalizePath: (path: string) => realpathSync(path),
        provider: input.providerFor(role),
        // A participant holds only its own role's tools: the reviewer's session has no write tool.
        tools: createDefaultTools({ cwd: init.projectDir }).filter((tool) =>
          role.tools.includes(tool.getName()),
        ),
        model: role.model ?? init.model,
        systemMessage: role.systemPrompt,
        permissions: { allow: [...role.tools], deny: [...init.deniedTools], ask: [] },
        permissionMode: 'acceptEdits',
        maxTurns: role.maxTurns,
        autoCompactThreshold: false,
        maxOutputTokens: init.maxTokens,
        temperature: init.temperature,
        onToolExecution: (event) => {
          if (event.type !== 'start') return;
          toolCallsByRole[role.name] = (toolCallsByRole[role.name] ?? 0) + 1;
          toolNames.push(event.toolName);
        },
      }),
    });
  });
  const selectorRole = roundtable.selectorRole;
  let selector: TurnSelector;
  if (roundtable.selector === 'ai') {
    if (selectorRole === undefined) throw new Error('An AI selector needs its role');
    selector = runtimeSelector({
      reference: { id: 'eval/selector', version: '1' },
      createAgent: () => {
        const provider = input.providerFor(selectorRole);
        return new ConversationAgent({
          name: selectorRole.name,
          aiProviders: [provider],
          defaultModel: {
            provider: provider.name,
            model: selectorRole.model ?? init.model,
            maxTokens: init.maxTokens,
            temperature: init.temperature,
          },
          systemMessage: selectorRole.systemPrompt,
        });
      },
    });
  } else {
    selector = roundRobin();
  }
  const room = createRoundtable({
    conversationId: 'coding-trial',
    purpose: init.prompt,
    participants,
    selector,
    store: new MemoryConversationStore(),
    limits: { maxTurnsPerRun: roundtable.maxTurns },
  });
  let result: RunResult | undefined;
  let error: string | undefined;
  try {
    result = await room.run({ signal: input.signal });
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : String(thrown);
  }
  const snapshot = room.snapshot();
  await room.dispose().catch(() => undefined);
  const status = result?.status ?? 'failed';
  const reason = result === undefined ? error : reasonOf(result);
  return {
    // Reaching the turn bound is the end the arm is designed for; the selector may finish earlier.
    completed:
      result !== undefined &&
      (result.status === 'completed' || (result.status === 'limited' && result.reason === 'turns')),
    interrupted: result?.status === 'cancelled',
    response: snapshot.messages.at(-1)?.content ?? '',
    toolCalls: Object.values(toolCallsByRole).reduce((sum, count) => sum + count, 0),
    toolNames,
    ...(error === undefined && result?.status !== 'failed'
      ? {}
      : { error: error ?? reason ?? 'the conversation failed' }),
    report: {
      status,
      ...(reason === undefined ? {} : { reason }),
      speakers: snapshot.turns.map((turn) => turn.participantId),
      toolCallsByRole,
    },
  };
}
