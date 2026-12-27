import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { confirmAction, isConfirmed } from '@robota-sdk/agent-core';
import {
  assertUnlinkedOwnerDirectory,
  ensureOwnerOnlyDirectory,
  writeOwnerOnlyFile,
} from '@robota-sdk/agent-core/node';
import { containsSensitiveMemoryContent, SkillCommandSource } from '@robota-sdk/agent-framework';

import type { ICommandModule, ISystemCommand } from '@robota-sdk/agent-framework';
import type { ICliWorkspaceSources } from './workspace-project-composition.js';

const entry = {
  name: 'skill-save',
  description: 'Review and save a personal slash skill for future sessions',
  modelDescription:
    'When a person wants to repeat a procedure, suggest /skill-save with a name, description and steps. Only the person can approve it. Returns the saved slash name or a refusal.',
  argumentHint: '<name> <description> | <steps>',
  userInvocable: true,
  modelInvocable: false,
  safety: 'write',
} as const;

const usage = `Usage: /skill-save ${entry.argumentHint}. Example: /skill-save review-patch Review a patch | Read the diff and list risks.`;
const refused = (message: string) => ({ success: false, message });

/** Save only the text the person supplied. A saved skill is available to all workspaces of this user. */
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

      const input = args.trim();
      const space = input.indexOf(' ');
      if (space < 1) return refused(usage);
      const name = input.slice(0, space);
      const text = input.slice(space + 1);
      const separator = text.indexOf('|');
      const description = text.slice(0, separator).trim();
      const steps = text.slice(separator + 1).trim();
      if (separator < 0 || !description || !steps) return refused(usage);
      if (
        !/^[a-z][a-z0-9-]{0,63}$/u.test(name) ||
        /^(?:list|con|prn|aux|nul|com\d|lpt\d)$/u.test(name)
      )
        return refused(
          'Use a short skill name starting with a lowercase letter, with only lowercase letters, digits and hyphens.',
        );
      // The skill engine expands variables and executes inline shell snippets. Save plain text only.
      if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|!\x60|\$/u.test(args) || containsSensitiveMemoryContent(args))
        return refused(
          'Use one line of plain text without secrets, shell expansion or placeholders.',
        );
      const directory = join(userRoot, 'skills', name);
      const file = join(directory, 'SKILL.md');
      const taken = () =>
        [...context.listCommands(), ...context.listSkills()].some(
          (item) => item.name.toLowerCase() === name,
        ) || existsSync(directory);
      const collision = `/${name} is already in use. Choose another name.`;
      if (taken()) return refused(collision);
      const answer = await interaction.ask(
        confirmAction('skill-save', `Save /${name} for future sessions?`, {
          description: `Personal skill stored as plain text across workspaces. The model cannot invoke it.\n\n${description}\n${steps}`,
          defaultYes: false,
        }),
      );
      if (!isConfirmed(answer)) return refused('Skill was not saved.');

      try {
        // A session caches its catalog. Check again against fresh project and user sources after review.
        assertUnlinkedOwnerDirectory(directory, userRoot);
        const current = new SkillCommandSource(workspace.contributionSources, workspace.skillRoots);
        if (taken() || current.getCommands().some((item) => item.name.toLowerCase() === name))
          return refused(collision);
        ensureOwnerOnlyDirectory(join(userRoot, 'skills'), {
          withinRoot: userRoot,
          rejectSymlinks: true,
        });
        mkdirSync(directory, { mode: 0o700 });
        const skill = [
          '---',
          `name: ${JSON.stringify(name)}`,
          `description: ${JSON.stringify(description)}`,
          'disable-model-invocation: true',
          '---',
          steps,
          '',
        ].join('\n');
        writeOwnerOnlyFile(file, skill, {
          createOnly: true,
          beforeCommit: () => assertUnlinkedOwnerDirectory(directory, userRoot),
        });
      } catch {
        return refused(
          'Could not safely create a personal skill. Check the user skills directory and choose an unused name.',
        );
      }
      return {
        success: true,
        message: `Saved /${name}. Start a new session, check /skills and run /${name}.`,
      };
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
