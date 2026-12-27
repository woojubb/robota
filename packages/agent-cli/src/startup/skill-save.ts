import { confirmAction, isConfirmed, textAction } from '@robota-sdk/agent-core';
import { PersonalSkills, refused, safeText, unsafe } from './personal-skills.js';

import type { IUserInteraction } from '@robota-sdk/agent-core';
import type {
  ICommandHostContext,
  ICommandModule,
  ISystemCommand,
} from '@robota-sdk/agent-framework';
import type { ICliWorkspaceSources } from './workspace-project-composition.js';

const entry = {
  name: 'skill-save',
  description: 'Save your steps or the last reply as a personal slash skill after review',
  modelDescription:
    'When a person wants to reuse a procedure, offer a short plain-text checklist and suggest /skill-save --last <name> <description>. Only a local user can review and save it. Returns the saved slash name or a refusal.',
  argumentHint: '<name> <description> | <steps> or --last <name> <description>',
  example: '/skill-save --last review-patch Review a patch',
  userInvocable: true,
  modelInvocable: false,
  safety: 'write',
} as const;

const usage = `Usage: /skill-save ${entry.argumentHint}. Example: ${entry.example}`;

function lastReply(context: ICommandHostContext) {
  const reply = context.getSession().getHistory().at(-1);
  if (
    reply?.role !== 'assistant' ||
    reply.state !== 'complete' ||
    reply.metadata?.['providerError'] === true ||
    reply.toolCalls?.length ||
    reply.parts?.some((part) => part.type !== 'text') ||
    !reply.content?.trim()
  )
    return undefined;
  return { id: reply.id, steps: reply.content.replace(/\r\n/g, '\n').trim() };
}

interface ISkillDraft {
  name: string;
  description: string;
  steps: string;
  replyId?: string;
}

function draftSkill(
  context: ICommandHostContext,
  args: string,
): ISkillDraft | ReturnType<typeof refused> {
  const input = args.trim();
  const fromReply = input.startsWith('--last ');
  const fields = fromReply ? input.slice('--last '.length).trimStart() : input;
  const space = fields.indexOf(' ');
  if (space < 1) return refused(usage);
  const name = fields.slice(0, space);
  const text = fields.slice(space + 1);
  const separator = text.indexOf('|');
  if (fromReply ? separator >= 0 : separator < 0) return refused(usage);
  const description = (fromReply ? text : text.slice(0, separator)).trim();
  if (!description) return refused(usage);
  if (!safeText(args)) return refused(unsafe);
  if (!fromReply) {
    const steps = text.slice(separator + 1).trim();
    return steps ? { name, description, steps } : refused(usage);
  }

  const reply = lastReply(context);
  if (!reply)
    return refused(
      'Ask for a completed, plain-text procedure first. No earlier reply was selected.',
    );
  return { name, description, steps: reply.steps, replyId: reply.id };
}

async function reviewSteps(interaction: IUserInteraction, draft: ISkillDraft) {
  const { name, description, steps, replyId } = draft;
  const review = (id: string, body: string) =>
    confirmAction(id, `Save /${name} for future sessions?`, {
      description: `Personal skill stored as plain text across workspaces. The model cannot invoke it.\n\n${description}\n${body}`,
      defaultYes: false,
    });
  const preview = review('skill-save', steps);
  const answer = await interaction.ask(
    replyId !== undefined
      ? {
          ...preview,
          options: [...(preview.options ?? []), { value: 'replace', label: 'Replace steps' }],
        }
      : preview,
  );
  const declined = refused('Skill was not saved.');
  if (isConfirmed(answer)) return steps;
  if (replyId === undefined || answer.type !== 'answer' || answer.values[0] !== 'replace')
    return declined;
  const replacement = await interaction.ask(
    textAction('skill-save-steps', 'Enter replacement steps on one line', {
      description: steps,
    }),
  );
  if (replacement.type !== 'answer' || !replacement.text?.trim()) return declined;
  if (!safeText(replacement.text)) return refused(unsafe);
  const edited = replacement.text.trim();
  return isConfirmed(await interaction.ask(review('skill-save-replacement', edited)))
    ? edited
    : declined;
}

/** Persist only the reviewed procedure. Personal skills are shared across this user's workspaces. */
export function withSkillSave(
  module: ICommandModule,
  userRoot: string,
  workspace: ICliWorkspaceSources,
): ICommandModule {
  if (module.name !== 'agent-command-skills') return module;
  const command: ISystemCommand = {
    ...entry,
    async execute(context, args) {
      const source = context.getCommandInvocationSource();
      if (
        source !== 'user' &&
        !(source === 'remote' && context.getCommandSurfaceLocalityEvidence?.() === 'local')
      )
        return refused('Ask a local user to run /skill-save directly.');
      const interaction = context.getUserInteraction();
      if (!interaction) return refused('Saving a skill requires an interactive confirmation.');

      const draft = draftSkill(context, args);
      if ('success' in draft) return draft;
      const reserved = (name: string) =>
        [...context.listCommands(), ...context.listSkills()].some(
          (item) => item.name.toLowerCase() === name,
        );
      const library = new PersonalSkills(userRoot, workspace, reserved);
      const current = () => {
        if (draft.replyId === undefined) return true;
        const reply = lastReply(context);
        return reply?.id === draft.replyId && reply.steps === draft.steps;
      };
      return library.create(draft, () => reviewSteps(interaction, draft), current);
    },
  };
  return {
    ...module,
    commandSources: [
      ...(module.commandSources ?? []),
      { name: entry.name, getCommands: () => [{ ...entry, source: entry.name }] },
    ],
    systemCommands: [...(module.systemCommands ?? []), command],
  };
}
