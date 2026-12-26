import type { ICliRuntimeContext } from '../product/runtime-context.js';
import type { TProviderDefinition } from '@robota-sdk/agent-core';
import {
  type TWorkspaceProjectAccess,
  type WorkspaceTrustService,
} from '@robota-sdk/agent-framework';
import { createBrokeredWorkspaceTrust } from './workspace-root-broker-composition.js';

import { formatProjectContributionPreview } from './project-contribution-preview.js';
import { trustQuestionFor } from './interactive-trust-prompt.js';
import { createInitialCliWorkspaceSettingsSources } from './workspace-project-composition.js';
import { providerEnvironmentReferences } from '../product/restart-environment.js';
import {
  QuestionNotAnsweredError,
  askOnTerminal,
  nameForTerminal,
  writeErrorLine,
  writeErrorText,
  writeText,
} from '../terminal-output/for-person.js';
import { writeForProgram } from '../terminal-output/for-program.js';

type TWorkspaceTrustAction = 'status' | 'grant' | 'revoke' | 'release';

function accessState(access: TWorkspaceProjectAccess): string {
  return access.status === 'trusted' ? 'trusted' : access.trustState;
}

function accessPath(access: TWorkspaceProjectAccess): string | undefined {
  return access.status === 'trusted' ? access.identity.displayPath : access.displayPath;
}

function printAccess(access: TWorkspaceProjectAccess, runtime: ICliRuntimeContext): void {
  writeText(`Workspace trust: ${accessState(access)}\n`);
  const displayPath = accessPath(access);
  if (displayPath !== undefined) writeText(`Workspace: ${nameForTerminal(displayPath)}\n`);
  if (access.status !== 'trusted') {
    writeText(
      'Project settings, hooks, plugins, skills, and provider overrides are disabled.\n',
    );
    if (access.trustState !== 'identity-unavailable') {
      writeText(`Grant access with: ${runtime.config.identity.cliName} trust --yes\n`);
    }
  }
}

/**
 * The state, the exact path (`workspace`), the same path as a person is to read it (`folder`), whether a
 * person can be asked, and what trust would load. Both names are there in every state: a client may show the
 * folder where no grant can cover it too. `askable` alone says whether it can ask.
 */
function trustStatusJson(
  access: TWorkspaceProjectAccess,
  cwd: string,
  runtime: ICliRuntimeContext,
  providerDefinitions: readonly TProviderDefinition[],
  candidate?: string,
): Record<string, unknown> {
  const question = trustQuestionFor(access, cwd, runtime);
  const workspace = accessPath(access) ?? cwd;
  return {
    state: accessState(access),
    workspace,
    folder: nameForTerminal(workspace),
    askable: question !== undefined,
    loads: question?.loads ?? [],
    ...(candidate === undefined ? {} : { candidate }),
    ...(access.status === 'trusted' ? {
      providerEnvRefs: providerEnvironmentReferences(
        createInitialCliWorkspaceSettingsSources(cwd, runtime, access),
        providerDefinitions,
      ),
    } : {}),
  };
}

/** Handle trust before normal startup; load project settings only after trusted admission. */
export async function runWorkspaceTrustCommand(
  argv: readonly string[],
  cwd: string,
  runtime: ICliRuntimeContext,
  providerDefinitions: readonly TProviderDefinition[],
  service?: WorkspaceTrustService,
): Promise<number> {
  const action = ((argv[0] !== undefined && !argv[0].startsWith('-') ? argv[0] : undefined) ??
    (argv.includes('--yes') ? 'grant' : 'status')) as TWorkspaceTrustAction;
  if (!['status', 'grant', 'revoke', 'release'].includes(action)) {
    writeErrorText(`Usage: ${runtime.config.identity.cliName} trust [status [--json]|grant|revoke|release] [--yes]\n`);
    return 1;
  }
  if (action !== 'status' && action !== 'release' && process.stdin.isTTY !== true && !argv.includes('--yes')) {
    writeErrorText(`${runtime.config.identity.cliName} trust ${action} requires --yes in headless mode.\n`);
    return 1;
  }
  try {
    const brokered = service === undefined ? await createBrokeredWorkspaceTrust(runtime) : undefined;
    const trust = service ?? brokered!;
    if (action === 'release') {
      const index = argv.indexOf('--candidate');
      if (brokered === undefined || index < 0 || argv[index + 1] === undefined) return 1;
      await brokered.release(argv[index + 1]!);
      return 0;
    }
    let prepared: string | undefined;
    if (action === 'grant' && brokered !== undefined) {
      if (process.stdin.isTTY !== true) {
        writeErrorText('Workspace trust requires a person at this terminal.\n');
        return 1;
      }
      prepared = await brokered.prepare(cwd);
      const current = await brokered.inspect(cwd);
      writeText(`Workspace: ${nameForTerminal(accessPath(current) ?? cwd)}\n`);
      writeText(formatProjectContributionPreview(current.identity, cwd, runtime));
      let answer: string;
      try {
        answer = await askOnTerminal('Trust this exact folder? [y/N] ', {
          unanswered: 'Workspace trust was not granted.',
        });
      } catch (error) {
        await brokered.release(prepared).catch(() => undefined);
        throw error;
      }
      if (!['y', 'yes'].includes(answer.trim().toLowerCase())) {
        await brokered.release(prepared);
        writeText('Workspace trust was not granted.\n');
        return 1;
      }
    }
    const access =
      action === 'grant'
        ? brokered === undefined ? await service!.grant(cwd) : await brokered.grant(cwd, prepared!)
        : action === 'revoke'
          ? await trust.revoke(cwd)
          : await trust.inspect(cwd);
    if (action === 'status' && argv.includes('--json')) {
      // For a client that asks a person itself (the desktop app) before it starts a runtime here.
      const candidate = brokered !== undefined && trustQuestionFor(access, cwd, runtime) !== undefined
        ? await brokered.prepare(cwd) : undefined;
      writeForProgram('json-result', `${JSON.stringify(trustStatusJson(access, cwd, runtime, providerDefinitions, candidate))}\n`);
      return 0;
    }
    printAccess(access, runtime);
    if (action === 'status' && access.status !== 'trusted') {
      writeText(formatProjectContributionPreview(access.identity, cwd, runtime));
    }
    // A grant succeeds when the folder ends up trusted; a revoke when it no longer is.
    if (action === 'grant') return access.status === 'trusted' ? 0 : 1;
    if (action === 'revoke') return access.status === 'trusted' ? 1 : 0;
    return 0;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    writeErrorLine(
      error instanceof QuestionNotAnsweredError
        ? reason
        : `Workspace trust ${action} failed: ${reason}`,
    );
    return 1;
  }
}
