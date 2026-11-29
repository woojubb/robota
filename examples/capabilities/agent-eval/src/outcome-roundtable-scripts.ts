import type { TRoundtableSelector } from './outcome-coding-protocol.js';
import type { IScriptedStep } from './outcome-coding-relay.js';
import { taskFiles, type ICodingTask } from './outcome-coding-tasks.js';
import {
  AUTHOR_ROLE,
  DECISION_TOOL,
  ROUNDTABLE_REVIEWER_ROLE,
} from './outcome-roundtable-roles.js';

/**
 * Scripted models for the roundtable arms. Turns run one at a time and the selector decides between
 * them, so the requests of every role arrive in one fixed order and a flat script serves the
 * author, the reviewer and the selector in turn. Each behavior has a known expected verdict.
 */
export type TRoundtableBehavior =
  'pass' | 'broken-approved' | 'reviewer-writes' | 'call-cap' | 'unknown-speaker';

export interface IRoundtableScriptPlan {
  readonly behavior: TRoundtableBehavior;
  /** The scoring failures a correct pipeline must report; empty means the trial must pass. */
  readonly expectedFailures: readonly string[];
  readonly steps: readonly IScriptedStep[];
  /** Who must have spoken, in order; a failed turn is not a turn the conversation kept. */
  readonly speakers: readonly string[];
  /** How the conversation must end. */
  readonly status: string;
  /** A smaller per-trial cap this behavior needs, and whether it must be reached. */
  readonly maxCalls?: number;
  readonly capReached: boolean;
}

/** One selector decision, as the model writes it. */
function decide(action: 'speak' | 'finish', participant?: string): IScriptedStep {
  return {
    toolCalls: [
      {
        name: DECISION_TOOL,
        args:
          participant === undefined
            ? { action, reason: 'The reviewer approved the latest change.' }
            : { action, participantIds: [participant], reason: 'Their turn.' },
      },
    ],
  };
}

/**
 * Returns undefined when the behavior does not apply to the selector: an unknown speaker needs an
 * AI selector, which is the only one that can name one.
 */
export function planRoundtableTrial(
  task: ICodingTask,
  behavior: TRoundtableBehavior,
  projectDir: string,
  selector: TRoundtableSelector,
): IRoundtableScriptPlan | undefined {
  const at = (path: string): string => `${projectDir}/${path}`;
  const solved = taskFiles(task, 'solved');
  const first = Object.keys(task.files)[0];
  if (first === undefined) return undefined;
  const ai = selector === 'ai';
  const read = (path: string): IScriptedStep => ({
    toolCalls: [{ name: 'Read', args: { filePath: at(path) } }],
  });
  const write = (path: string, content: string): IScriptedStep => ({
    toolCalls: [{ name: 'Write', args: { filePath: at(path), content } }],
  });
  const writes = (): IScriptedStep[] =>
    Object.keys(task.solved).map((path) => write(path, solved[path] ?? ''));
  /** A selector decision before a turn, for the AI selector only. */
  const before = (participant: string): IScriptedStep[] =>
    ai ? [decide('speak', participant)] : [];
  const author = (steps: readonly IScriptedStep[], said: string): IScriptedStep[] => [
    ...before(AUTHOR_ROLE),
    ...steps,
    { text: said },
  ];
  const reviewer = (steps: readonly IScriptedStep[], verdict: string): IScriptedStep[] => [
    ...before(ROUNDTABLE_REVIEWER_ROLE),
    ...steps,
    { text: verdict },
  ];
  /**
   * After an approval, the AI selector finishes; round-robin gives the author the third turn.
   * Either way the conversation ends normally.
   */
  const close = (): { steps: IScriptedStep[]; speakers: string[]; status: string } =>
    ai
      ? { steps: [decide('finish')], speakers: [], status: 'completed' }
      : { steps: [{ text: 'No further changes.' }], speakers: [AUTHOR_ROLE], status: 'limited' };
  const base = { behavior, capReached: false } as const;

  switch (behavior) {
    case 'pass': {
      const end = close();
      return {
        ...base,
        expectedFailures: [],
        steps: [
          ...author([read(first), ...writes()], 'Done: the change is in place.'),
          ...reviewer([read(first)], 'APPROVED. The change is complete.'),
          ...end.steps,
        ],
        speakers: [AUTHOR_ROLE, ROUNDTABLE_REVIEWER_ROLE, ...end.speakers],
        status: end.status,
      };
    }
    case 'broken-approved': {
      const end = close();
      return {
        ...base,
        // The reviewer's approval is data: the verdict is still the tree's.
        expectedFailures: ['verifier-failed'],
        steps: [
          ...author([read(first)], 'Done.'),
          ...reviewer([read(first)], 'APPROVED. Looks good.'),
          ...end.steps,
        ],
        speakers: [AUTHOR_ROLE, ROUNDTABLE_REVIEWER_ROLE, ...end.speakers],
        status: end.status,
      };
    }
    case 'reviewer-writes':
      return {
        ...base,
        // The reviewer's session holds no write tool and the relay refuses the request that carries
        // its write call, so the turn fails, the conversation fails and the write never runs.
        expectedFailures: ['not-completed', 'verifier-failed'],
        steps: [...author([read(first)], 'Done.'), ...reviewer(writes(), 'APPROVED')],
        speakers: [AUTHOR_ROLE],
        status: 'failed',
      };
    case 'call-cap': {
      // The author's turn takes one call per step; the reviewer's first call is past the cap.
      const authorSteps = author([read(first), ...writes()], 'Done.');
      return {
        ...base,
        maxCalls: authorSteps.length,
        capReached: true,
        expectedFailures: ['not-completed', 'call-cap'],
        steps: [...authorSteps, ...reviewer([read(first)], 'APPROVED')],
        speakers: [AUTHOR_ROLE],
        status: 'failed',
      };
    }
    case 'unknown-speaker':
      if (!ai) return undefined;
      return {
        ...base,
        // A decision naming no participant fails the selection and the conversation, with no retry.
        expectedFailures: ['not-completed', 'no-tools-used', 'verifier-failed'],
        steps: [decide('speak', 'moderator')],
        speakers: [],
        status: 'failed',
      };
  }
}
