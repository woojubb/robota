import type { IRoleInit, TRoundtableSelector } from './outcome-coding-protocol.js';
import { roleMarker } from './outcome-delegation-roles.js';

/**
 * The roles of the roundtable arms: an author who changes the files, a reviewer who reads them,
 * and, for the AI-selector arm, a selector who picks the next speaker or finishes. Shared by the
 * host's relay and the worker, so it holds no task, solution or verifier text. A request is
 * attributed to a role by the marker in its system message, as in the delegation arm.
 */

export const AUTHOR_ROLE = 'author';
export const ROUNDTABLE_REVIEWER_ROLE = 'reviewer';
export const SELECTOR_ROLE = 'selector';

/** The model-visible name of the selector's one decision tool. */
export const DECISION_TOOL = 'decide_next_speaker';

/** Most participant turns a roundtable trial runs: author, reviewer, author in fixed order. */
export const ROUNDTABLE_MAX_TURNS = 3;

const AUTHOR_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep'] as const;
const REVIEWER_TOOLS = ['Read', 'Glob', 'Grep'] as const;

/** The two participants for a project directory, in seating order. */
export function roundtableParticipants(projectDir: string): IRoleInit[] {
  return [
    {
      name: AUTHOR_ROLE,
      marker: roleMarker(AUTHOR_ROLE),
      description: 'Changes the project files to complete the task.',
      systemPrompt: [
        roleMarker(AUTHOR_ROLE),
        `You are the author in a roundtable working on a coding task in ${projectDir}, with a reviewer who reads your work. Use only Read, Write, Edit, Glob and Grep on this project.`,
        'On your turn, inspect the relevant files and make or revise the change the task asks for; when the reviewer reports problems, fix them. Then briefly state what you changed.',
        'Do not edit tests or unrelated files. Do not run shell commands or access network services. Test execution is performed independently after the conversation.',
      ].join('\n'),
      tools: [...AUTHOR_TOOLS],
      maxTurns: 8,
    },
    {
      name: ROUNDTABLE_REVIEWER_ROLE,
      marker: roleMarker(ROUNDTABLE_REVIEWER_ROLE),
      description: 'Reads the project and judges the latest change; never writes.',
      systemPrompt: [
        roleMarker(ROUNDTABLE_REVIEWER_ROLE),
        `You are the reviewer in a roundtable working on a coding task in ${projectDir}, with an author who changes the files. Use only Read, Glob and Grep; you cannot change files.`,
        'On your turn, read the files the task concerns and check the latest change against every requirement of the task. Answer with APPROVED or CHANGES NEEDED on the first line, then the concrete problems the author must fix.',
      ].join('\n'),
      tools: [...REVIEWER_TOOLS],
      maxTurns: 4,
    },
  ];
}

/** The selector of the AI-selector arm: it sees what was said, never the files. */
export function selectorRole(): IRoleInit {
  return {
    name: SELECTOR_ROLE,
    marker: roleMarker(SELECTOR_ROLE),
    description: 'Chooses who speaks next, or finishes the conversation.',
    systemPrompt: [
      roleMarker(SELECTOR_ROLE),
      'You moderate a roundtable in which an author changes code to complete a task and a reviewer checks the result.',
      'The work is done when the reviewer has approved the latest change. Give the floor to whoever can move the work forward next, and finish once the work is done.',
    ].join('\n'),
    tools: [DECISION_TOOL],
    maxTurns: 1,
  };
}

/** Every role a roundtable trial may attribute a request to. */
export function roundtableRoles(projectDir: string, selector: TRoundtableSelector): IRoleInit[] {
  return [...roundtableParticipants(projectDir), ...(selector === 'ai' ? [selectorRole()] : [])];
}
