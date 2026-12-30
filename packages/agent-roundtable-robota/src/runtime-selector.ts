import { quoteContent } from '@robota-sdk/agent-roundtable/participant';
import { EmptyCompletionError, FunctionTool } from '@robota-sdk/agent-core';
import type {
  IExecutionJournal,
  IToolWithEventService,
  ConversationAgent,
} from '@robota-sdk/agent-core';
import type {
  RuntimeReference,
  SelectionContext,
  Selection,
  SelectorRegistration,
  TurnSelector,
} from '@robota-sdk/agent-roundtable';
import { meterJournal } from './metering-journal';
import {
  assertCallsAreBounded,
  normalizeEnforcement,
  type RuntimeEnforcement,
  type SelectorEnforcement,
} from './enforcement';
import { assertCallersAreMetered } from './unmetered-callers';
import { RuntimeParticipantError, SelectorDecisionError } from './errors';

const DECISION_TOOL_NAME = 'decide_next_speaker';

export interface RuntimeSelectorOptions {
  reference: RuntimeReference;
  createAgent(): ConversationAgent | Promise<ConversationAgent>;
  /** Reject a `parallel` decision naming more participants than this. Unset = no limit. */
  maxParallel?: number;
  /**
   * Declares that the decision call can be bounded before dispatch (the decision tool is free).
   * With it the selector declares `modelCalls: 'enforced'`; without it, `'metered'`.
   */
  enforcement?: SelectorEnforcement;
}

function discardingJournal(): IExecutionJournal {
  return { append: async () => {} };
}

function decisionTool(candidateIds: readonly string[]): IToolWithEventService {
  return new FunctionTool(
    {
      name: DECISION_TOOL_NAME,
      description:
        'Decide who speaks next in this conversation, or finish it. Call this exactly once.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['speak', 'finish'] },
          participantIds: {
            type: 'array',
            items: { type: 'string', enum: [...candidateIds] },
            description: 'One id to speak, several for a parallel group. Unused for "finish".',
          },
          reason: { type: 'string', description: 'Why this decision, or why the run finishes.' },
        },
        required: ['action'],
      },
    },
    async (args: Record<string, unknown>) => JSON.stringify(args),
  );
}

function renderContext(context: SelectionContext): string {
  const roster = context.participants
    .map((p) => `- ${p.id} (${p.kind}${p.description ? `: ${p.description}` : ''})`)
    .join('\n');
  // Without the messages the model would decide on ids and outcome kinds alone, never on what was
  // said. Rendered with the same per-message escaping `render.ts` uses. `context.messages` is the
  // conversation's whole shared transcript, not a bounded window — no context policy limits a
  // selector's own view the way `contextPolicy` limits a participant's; every decision resends
  // everything sent so far, so its cost grows with the conversation (see the package README).
  const shared = context.messages
    .map((m) => `### From ${m.participantId}\n${quoteContent(m.content)}`)
    .join('\n\n');
  const recent = context.turns
    .slice(-10)
    .map((t) => `- ${t.participantId}: ${t.outcome}`)
    .join('\n');
  return [
    'Decide who speaks next by calling the decision tool exactly once.',
    `Participants:\n${roster || '(none)'}`,
    `Shared conversation:\n${shared || '(none yet)'}`,
    `Recent turns:\n${recent || '(none yet)'}`,
    `Turns remaining this run: ${context.remainingTurns}`,
  ].join('\n\n');
}

interface Decision {
  action: 'speak' | 'finish';
  participantIds?: unknown;
  reason?: unknown;
}

function toSelection(
  decision: Decision,
  candidateIds: readonly string[],
  maxParallel: number | undefined,
): Selection {
  if (decision.action === 'finish') {
    return {
      kind: 'finish',
      reason: typeof decision.reason === 'string' ? decision.reason : 'done',
    };
  }
  if (decision.action !== 'speak')
    throw new SelectorDecisionError(
      'invalid-decision',
      `Unknown decision action: ${decision.action}`,
    );
  const ids = decision.participantIds;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string'))
    throw new SelectorDecisionError(
      'invalid-decision',
      'A speak decision requires participant ids',
    );
  const unique = new Set(ids);
  if (unique.size !== ids.length)
    throw new SelectorDecisionError(
      'invalid-decision',
      'A speak decision named the same participant twice',
    );
  if (maxParallel !== undefined && ids.length > maxParallel)
    throw new SelectorDecisionError(
      'invalid-decision',
      `A speak decision named more participants (${ids.length}) than maxParallel (${maxParallel})`,
    );
  const unknown = (ids as string[]).find((id) => !candidateIds.includes(id));
  if (unknown)
    throw new SelectorDecisionError('unknown-participant', `Unknown participant id: ${unknown}`);
  return ids.length === 1
    ? { kind: 'speak', participantId: ids[0] as string }
    : { kind: 'parallel', participantIds: ids as string[] };
}

/**
 * Select the next speaker(s) by asking a ConversationAgent agent to call one decision tool, exactly once.
 *
 * The agent `createAgent()` returns is built and reused for the selector's lifetime; it must
 * carry no tools of its own — the decision tool is the only one added, per call, scoped to that
 * call's candidate ids, and removed again in a `finally` so a cancelled or failed decision never
 * leaves it behind for the next `select()` to trip over — because an agent free to call something
 * else could never be trusted to decide. Its history is cleared before every decision: reused
 * across decisions with no checkpoint of its own, it would otherwise accumulate private history a
 * freshly reloaded selector never sees, so a live selector's judgment (and its cost) would drift
 * from a reloaded one deciding from the same `SelectionContext`. Exactly one provider call is made
 * per decision: `allowToolOnlyCompletion` and a one-round cap keep the pipeline from forcing a
 * second, follow-up call for a decision that ends in a tool call rather than text. A decision this
 * cannot resolve to exactly one `Selection` — no call, more than one call, an unknown or duplicated
 * participant id, an oversized parallel group — throws `SelectorDecisionError` and fails the run;
 * there is no retry.
 */
export function runtimeSelector(options: RuntimeSelectorOptions): TurnSelector {
  // Validated first, so a null or malformed declaration is refused rather than read as absent.
  const given =
    options.enforcement !== undefined
      ? normalizeEnforcement(options.enforcement as RuntimeEnforcement)
      : undefined;
  const declared = given && {
    providerAttempts: given.providerAttempts,
    requestOverheadTokens: given.requestOverheadTokens,
    freeTools: [DECISION_TOOL_NAME],
  };
  const enforcement = declared && normalizeEnforcement(declared);
  let agentPromise: Promise<ConversationAgent> | undefined;
  let deciding = false;
  return {
    reference: options.reference,
    modelCalls: enforcement ? 'enforced' : 'metered',
    async select(context, { signal, services }) {
      // The reused agent's history and tools below are this one instance's private, mutable
      // state; a second select() overlapping the first — one instance shared by two
      // conversations, most often — would interleave clearHistory()/updateTools() between them
      // and corrupt both decisions. Each conversation needs its own instance.
      if (deciding)
        throw new RuntimeParticipantError(
          'resource-reused',
          'This runtimeSelector instance is already deciding a selection; use a separate instance per conversation',
        );
      deciding = true;
      try {
        const candidateIds = context.participants.map((p) => p.id);
        if (candidateIds.length === 0)
          throw new SelectorDecisionError(
            'no-candidates',
            'No participants are available to select',
          );
        if (!agentPromise) agentPromise = Promise.resolve(options.createAgent());
        const agent = await agentPromise;
        // A tool left behind by a cancelled or failed PREVIOUS decision (if the `finally` below
        // were ever interrupted) must not permanently lock out every later decision — only a tool
        // genuinely foreign to this selector should.
        const existingTools = (agent.getConfig().tools ?? []).filter(
          (tool) => tool.getName() !== DECISION_TOOL_NAME,
        );
        if (existingTools.length > 0)
          throw new SelectorDecisionError(
            'invalid-decision',
            'The selector agent must carry no tools of its own',
          );
        const config = agent.getConfig();
        assertCallersAreMetered({ providers: config.aiProviders });
        if (enforcement)
          assertCallsAreBounded({
            providers: config.aiProviders,
            outputCap: config.defaultModel.maxTokens,
            outputCapField: 'defaultModel.maxTokens',
            toolNames: [],
            enforcement,
          });
        agent.clearHistory();
        await agent.updateTools([decisionTool(candidateIds)]);
        const before = agent.getHistory().length;
        const meteredJournal = meterJournal(discardingJournal(), services, declared);
        try {
          await agent.run(renderContext(context), {
            signal,
            executionJournal: meteredJournal,
            maxExecutionRounds: 1,
            allowToolOnlyCompletion: true,
          });
        } catch (error) {
          // A reply with neither text nor a tool call is still a decision the model did not make.
          if (!signal.aborted && error instanceof EmptyCompletionError)
            throw new SelectorDecisionError('no-decision', 'The selector agent made no decision');
          throw error;
        } finally {
          // Cancellation (including a timeout during selection) can make `run` reject — most
          // often via an `ExecutionJournalError` wrapping a rejected admission, which agent-core
          // rethrows even while the signal is aborted. Resetting here, unconditionally, is what
          // keeps that failure from also disabling every later select() on this reused agent.
          await agent.updateTools([]);
        }
        const decisionCalls = agent
          .getHistory()
          .slice(before)
          .flatMap((message) =>
            message.role === 'assistant' && message.toolCalls ? message.toolCalls : [],
          )
          .filter((call) => call.function.name === DECISION_TOOL_NAME);
        if (decisionCalls.length === 0)
          throw new SelectorDecisionError('no-decision', 'The selector agent made no decision');
        if (decisionCalls.length > 1)
          throw new SelectorDecisionError(
            'multiple-decisions',
            'The selector agent made more than one decision',
          );
        let decision: Decision;
        try {
          decision = JSON.parse(decisionCalls[0]!.function.arguments) as Decision;
        } catch {
          throw new SelectorDecisionError(
            'invalid-decision',
            'Decision arguments were not valid JSON',
          );
        }
        return toSelection(decision, candidateIds, options.maxParallel);
      } finally {
        deciding = false;
      }
    },
  };
}

/** `RoundtableRegistry.resolveSelector` entry for `runtimeSelector`; the policy is stateless. */
export function runtimeSelectorRegistration(options: RuntimeSelectorOptions): SelectorRegistration {
  runtimeSelector(options);
  return {
    reference: options.reference,
    create: () => runtimeSelector(options),
  };
}
