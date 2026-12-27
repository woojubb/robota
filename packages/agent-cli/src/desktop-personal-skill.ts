import { readProductConversationMode } from '@robota-sdk/agent-local-host';

import { createCliRuntimeContext } from './product/runtime-context.js';
import { buildCommandSetup } from './startup/command-setup.js';
import { PersonalSkills, refused, type IPersonalSkill } from './startup/personal-skills.js';
import { createBrokeredWorkspaceTrust } from './startup/workspace-root-broker-composition.js';
import { parseCliArgs } from './utils/cli-args.js';

import type { IProductConfig, TConfigEnvironment } from '@robota-sdk/product-config';

interface IDesktopSkillRequest extends IPersonalSkill {
  readonly config: IProductConfig;
  readonly environment: TConfigEnvironment;
  readonly cwd: string;
  readonly confirm: (draft: IPersonalSkill) => Promise<boolean>;
  readonly isCurrent: () => boolean;
}

/** Only the native main process supplies the live folder, window check and final approval. */
export async function saveDesktopPersonalSkill(
  options: IDesktopSkillRequest,
): Promise<{ success: boolean; message: string }> {
  const { config, environment, cwd } = options;
  const unavailable = refused(
    'Open a trusted local folder in a plain conversation to save a skill.',
  );
  try {
    const runtime = createCliRuntimeContext(config, environment);
    const current = () =>
      options.isCurrent() && readProductConversationMode(runtime.layout.userRoot) === 'plain';
    if (!current()) return unavailable;
    const broker = await createBrokeredWorkspaceTrust(runtime, 'attach-only');
    try {
      const access = await broker.inspect(cwd);
      if (access.status !== 'trusted' || !current()) return unavailable;
      const setup = buildCommandSetup(
        cwd,
        { ...parseCliArgs([]), disableUpdateCheck: true },
        { productRuntime: runtime, projectAccess: access },
        '',
      );
      const modules = [...setup.baseCommandModules, ...setup.fixedCommandModules];
      const reserved = (name: string) =>
        modules.some(
          (module) =>
            module.systemCommands?.some((command) => command.name.toLowerCase() === name) ||
            module.commandSources?.some((source) =>
              source.getCommands().some((command) => command.name.toLowerCase() === name),
            ),
        );
      const library = new PersonalSkills(
        runtime.layout.userRoot,
        setup.workspaceComposition,
        reserved,
      );
      return await library.create(
        options,
        async (draft) => {
          const { steps } = draft;
          if (!(await options.confirm(draft))) return refused('Skill was not saved.');
          if (!current() || (await broker.inspect(cwd)).status !== 'trusted') return unavailable;
          return steps;
        },
        current,
      );
    } finally {
      broker.close();
    }
  } catch {
    return unavailable;
  }
}
