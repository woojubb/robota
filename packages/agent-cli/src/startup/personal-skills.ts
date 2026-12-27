import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertUnlinkedOwnerDirectory,
  ensureOwnerOnlyDirectory,
  writeOwnerOnlyFile,
} from '@robota-sdk/agent-core/node';
import {
  containsSensitiveMemoryContent,
  decodeFrontmatter,
  SkillCommandSource,
} from '@robota-sdk/agent-framework';
import { readProductConversationMode } from '@robota-sdk/agent-local-host';
import { createNodeHostContributionSource } from '@robota-sdk/agent-framework/node';
import { tryHoldStoreLock } from '../product/store-lock.js';

import type { ICliWorkspaceSources } from './workspace-project-composition.js';

export interface IPersonalSkill {
  readonly name: string;
  readonly description: string;
  readonly steps: string;
}

export interface ISavedSkill extends IPersonalSkill {
  readonly enabled: boolean;
}

export const refused = (message: string) => ({ success: false as const, message });
export const unsafe = 'Use plain text without secrets, shell expansion or placeholders.';
const changed = 'The personal skill or its context changed during review. Check it and try again.';
const failure =
  'Could not safely save a personal skill. Check the user skills directory and try again.';

// The skill engine expands variables, runs inline shell snippets and wraps instructions in a skill tag.
export function safeText(text: string): boolean {
  return (
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|!\x60|\$|<\/?skill\b/iu.test(text) &&
    !containsSensitiveMemoryContent(text)
  );
}

function validName(name: string): boolean {
  return (
    /^[a-z][a-z0-9-]{0,63}$/u.test(name) && !/^(?:list|con|prn|aux|nul|com\d|lpt\d)$/u.test(name)
  );
}

export function personalSkillDraft({
  name,
  description,
  steps,
}: IPersonalSkill): IPersonalSkill | ReturnType<typeof refused> {
  if (!validName(name))
    return refused(
      'Use a short skill name starting with a lowercase letter, with only lowercase letters, digits and hyphens.',
    );
  if (!description.trim() || description.length > 256 || !steps.trim())
    return refused('Include a description of up to 256 characters and nonempty steps.');
  const body = steps.replace(/\r\n/g, '\n').trim();
  // Keep the complete draft readable in a terminal or native dialog. Never truncate a procedure.
  if (body.length > 1200 || body.split('\n').length > 16)
    return refused('Use a shorter checklist of up to 1,200 characters and 16 lines.');
  if (!safeText(name) || !safeText(description) || !safeText(body.replaceAll('\n', ' ')))
    return refused(unsafe);
  return { name, description: description.trim(), steps: body };
}

function render(skill: ISavedSkill): string {
  return [
    '---',
    `name: ${JSON.stringify(skill.name)}`,
    `description: ${JSON.stringify(skill.description)}`,
    'metadata:',
    '  personal-procedure: 1',
    'disable-model-invocation: true',
    ...(!skill.enabled ? ['user-invocable: false'] : []),
    '---',
    skill.steps,
    '',
  ].join('\n');
}

/** A merged catalog can contain project and plugin names. Only this user's canonical files are manageable. */
export class PersonalSkills {
  constructor(
    private readonly root: string,
    private readonly workspace: ICliWorkspaceSources,
    private readonly reserved: (name: string) => boolean,
  ) {}

  read(name: string): ISavedSkill | undefined {
    if (!validName(name) || !this.plain()) return undefined;
    const directory = join(this.root, 'skills', name);
    assertUnlinkedOwnerDirectory(directory, this.root);
    const file = join(directory, 'SKILL.md');
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid()))
      return undefined;
    // Even a full 1,200-character checklist plus a quoted title and metadata fits in 8 KiB.
    if (stat.size > 8192) return undefined;
    const content = createNodeHostContributionSource(this.root).readText(
      `skills/${name}/SKILL.md`,
      'review personal skill',
    );
    if (!content) return undefined;
    const decoded = decodeFrontmatter({ profile: 'skill', source: file, content });
    if (
      !decoded.ok ||
      decoded.metadata.metadata?.['personal-procedure'] !== 1 ||
      !decoded.metadata.description
    )
      return undefined;
    const draft = personalSkillDraft({
      name,
      description: decoded.metadata.description,
      steps: decoded.body,
    });
    if ('success' in draft) return undefined;
    const skill = { ...draft, enabled: decoded.metadata.userInvocable !== false };
    return render(skill) === content ? skill : undefined;
  }

  list(): ISavedSkill[] {
    if (!this.plain()) return [];
    const source = createNodeHostContributionSource(this.root);
    assertUnlinkedOwnerDirectory(join(this.root, 'skills'), this.root);
    if (source.inspectKind('skills', 'find personal skills') !== 'directory') return [];
    return source.listDirectory('skills', 'list personal skills').flatMap((entry) => {
      if (entry.kind !== 'directory') return [];
      const skill = this.read(entry.name);
      return skill ? [skill] : [];
    });
  }

  private plain(): boolean {
    return readProductConversationMode(this.root) === 'plain';
  }

  private taken(name: string): boolean {
    assertUnlinkedOwnerDirectory(join(this.root, 'skills', name), this.root);
    if (this.reserved(name) || existsSync(join(this.root, 'skills', name))) return true;
    const current = new SkillCommandSource(
      this.workspace.contributionSources,
      this.workspace.skillRoots,
    );
    return current.getCommands().some((item) => item.name.toLowerCase() === name);
  }

  async create(
    input: IPersonalSkill,
    review: (draft: IPersonalSkill) => Promise<string | ReturnType<typeof refused>>,
    current: () => boolean,
  ) {
    const draft = personalSkillDraft(input);
    if ('success' in draft) return draft;
    if (!this.plain() || !current()) return refused(changed);
    if (this.taken(draft.name))
      return refused(`/${draft.name} is already in use. Choose another name.`);
    const steps = await review(Object.freeze(draft));
    if (typeof steps !== 'string') return steps;
    return this.commit({ ...draft, steps, enabled: true }, undefined, current);
  }

  update(previous: ISavedSkill, skill: ISavedSkill) {
    return this.commit(skill, previous);
  }

  private commit(skill: ISavedSkill, previous: ISavedSkill | undefined, current = () => true) {
    const draft = personalSkillDraft(skill);
    if ('success' in draft) return draft;
    const { name } = draft;
    const directory = join(this.root, 'skills', name);
    try {
      if (!this.plain() || !current()) return refused(changed);
      assertUnlinkedOwnerDirectory(directory, this.root);
      ensureOwnerOnlyDirectory(join(this.root, 'skills'), {
        withinRoot: this.root,
        rejectSymlinks: true,
      });
      const lock = tryHoldStoreLock(join(this.root, 'personal-skills.lock'));
      if (!lock) return refused('Personal skills are being changed. Check them and try again.');
      try {
        if (!previous) {
          if (this.taken(name)) return refused(`/${name} is already in use. Choose another name.`);
          mkdirSync(directory, { mode: 0o700 });
        }
        writeOwnerOnlyFile(
          join(directory, 'SKILL.md'),
          render({ ...draft, enabled: skill.enabled }),
          {
            createOnly: !previous,
            beforeCommit: () => {
              assertUnlinkedOwnerDirectory(directory, this.root);
              if (!this.plain() || !current() || !lock.holds()) throw new Error(changed);
              if (previous) {
                const saved = this.read(name);
                if (!saved || render(saved) !== render(previous)) throw new Error(changed);
              }
            },
          },
        );
      } finally {
        lock.release();
      }
    } catch (error) {
      return refused(error instanceof Error && error.message === changed ? changed : failure);
    }
    return {
      success: true,
      message: `${previous ? 'Updated' : 'Saved'} /${name}. Start a new session to use the updated catalog. ${skill.enabled ? `Check /skills and run /${name}.` : 'Existing sessions keep their previous instructions.'}`,
    };
  }
}
