import { confirmAction, isConfirmed, selectAction, textAction } from '@robota-sdk/agent-core';
import {
  PersonalSkills,
  personalSkillDraft,
  refused,
  safeText,
  unsafe,
  type IPersonalSkill,
  type ISavedSkill,
} from './personal-skills.js';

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

const management = {
  name: 'skill-manage',
  description: 'Inspect, edit, disable or re-enable your saved personal procedures',
  modelDescription:
    'When someone wants to revise or stop using a personal procedure, suggest /skill-manage [name]. Only the person can inspect and change the saved steps. Returns the outcome for future sessions or a refusal.',
  argumentHint: '[name]',
  example: '/skill-manage review-patch',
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

interface ISkillDraft extends IPersonalSkill {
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

const declined = refused('Skill was not saved.');
const scope = 'Personal skill stored as plain text across workspaces. The model cannot invoke it.';

function previewText(skill: IPersonalSkill): string {
  return `${scope}\n\n${skill.description}\n${skill.steps}`;
}

function review(id: string, title: string, skill: IPersonalSkill) {
  return confirmAction(id, title, {
    description: previewText(skill),
    defaultYes: false,
  });
}

async function replaceSteps(interaction: IUserInteraction, draft: IPersonalSkill) {
  const response = await interaction.ask(
    textAction('skill-save-steps', 'Enter replacement steps on one line', {
      description: draft.steps,
    }),
  );
  if (response.type !== 'answer' || !response.text?.trim()) return declined;
  if (!safeText(response.text)) return refused(unsafe);
  const edited = personalSkillDraft({ ...draft, steps: response.text });
  if ('success' in edited) return edited;
  const question = review(
    'skill-save-replacement',
    `Save the new steps for /${draft.name} in future sessions?`,
    edited,
  );
  return isConfirmed(await interaction.ask(question)) ? edited.steps : declined;
}

async function reviewSteps(
  interaction: IUserInteraction,
  draft: IPersonalSkill,
  fromReply: boolean,
) {
  const preview = review('skill-save', `Save /${draft.name} for future sessions?`, draft);
  const answer = await interaction.ask(
    fromReply
      ? {
          ...preview,
          options: [...(preview.options ?? []), { value: 'replace', label: 'Replace steps' }],
        }
      : preview,
  );
  if (isConfirmed(answer)) return draft.steps;
  if (!fromReply || answer.type !== 'answer' || answer.values[0] !== 'replace') return declined;
  return replaceSteps(interaction, draft);
}

async function manageSkill(library: PersonalSkills, interaction: IUserInteraction, input: string) {
  let skill: ISavedSkill | undefined;
  if (input) skill = library.read(input);
  else {
    const choices = library.list();
    if (!choices.length)
      return refused('No personal procedures found. Create one with /skill-save.');
    const answer = await interaction.ask(
      selectAction(
        'skill-manage-list',
        'Choose a personal skill to inspect',
        choices.map((item) => ({
          value: item.name,
          label: `/${item.name}${item.enabled ? '' : ' (disabled)'} — ${item.description}`,
        })),
      ),
    );
    if (answer.type !== 'answer') return declined;
    skill = choices.find((item) => item.name === answer.values[0]);
  }
  if (!skill)
    return refused('Only unchanged personal files created by /skill-save can be managed.');
  const { name, enabled } = skill;
  const action = enabled ? 'disable' : 'enable';
  const label = enabled ? 'Disable' : 'Enable';
  const choice = await interaction.ask(
    selectAction(
      'skill-manage-action',
      `/${name} (${enabled ? 'enabled' : 'disabled'})`,
      [
        { value: 'done', label: 'Done' },
        { value: 'replace', label: 'Replace steps' },
        { value: action, label },
      ],
      {
        default: { values: ['done'] },
        description: previewText(skill),
      },
    ),
  );
  if (choice.type !== 'answer') return declined;
  const [selected] = choice.values;
  if (selected === 'done') return { success: true, message: `/${name} is unchanged.` };
  if (selected === 'replace') {
    const steps = await replaceSteps(interaction, skill);
    if (typeof steps !== 'string') return steps;
    return library.update(skill, { ...skill, steps });
  }
  if (selected !== action) return declined;
  const question = review('skill-manage-confirm', `${label} /${name} for future sessions?`, skill);
  if (!isConfirmed(await interaction.ask(question))) return declined;
  return library.update(skill, { ...skill, enabled: !enabled });
}

/** Persist only the reviewed procedure. Personal skills are shared across this user's workspaces. */
export function withSkillSave(
  module: ICommandModule,
  userRoot: string,
  workspace: ICliWorkspaceSources,
): ICommandModule {
  if (module.name !== 'agent-command-skills') return module;
  const entries = [entry, management];
  const commands = entries.map((spec): ISystemCommand => ({
    ...spec,
    async execute(context, args) {
      const source = context.getCommandInvocationSource();
      if (
        source !== 'user' &&
        !(
          spec === entry &&
          source === 'remote' &&
          context.getCommandSurfaceLocalityEvidence?.() === 'local'
        )
      )
        return refused(`Ask a local user to run /${spec.name} directly.`);
      const interaction = context.getUserInteraction();
      if (!interaction) return refused('Saving a skill requires an interactive confirmation.');

      const reserved = (name: string) =>
        [...context.listCommands(), ...context.listSkills()].some(
          (item) => item.name.toLowerCase() === name,
        );
      const library = new PersonalSkills(userRoot, workspace, reserved);
      try {
        if (spec === management) return await manageSkill(library, interaction, args.trim());
        const draft = draftSkill(context, args);
        if ('success' in draft) return draft;
        const current = () => {
          if (draft.replyId === undefined) return true;
          const reply = lastReply(context);
          return reply?.id === draft.replyId && reply.steps === draft.steps;
        };
        return await library.create(
          draft,
          (validated) => reviewSteps(interaction, validated, draft.replyId !== undefined),
          current,
        );
      } catch {
        return refused(
          'Personal skills could not be read safely. Check the user skills directory.',
        );
      }
    },
  }));
  return {
    ...module,
    commandSources: [
      ...(module.commandSources ?? []),
      ...entries.map((spec) => ({
        name: spec.name,
        getCommands: () => [{ ...spec, source: spec.name }],
      })),
    ],
    systemCommands: [...(module.systemCommands ?? []), ...commands],
  };
}
