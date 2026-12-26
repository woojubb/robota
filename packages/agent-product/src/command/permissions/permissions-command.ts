import {
  formatCommandPermissionsMessage,
  formatInvalidPermissionModeMessage,
  isPermissionMode,
  parsePermissionModeArgument,
  readCommandPermissionsState,
  retryCommandPermissionDenial,
  writeCommandPermissionMode,
} from '@robota-sdk/agent-framework';

import type {
  ICommandHostAdapterAccess,
  ICommandHostSessionAccess,
  IPermissionRuleRemoval,
} from '@robota-sdk/agent-framework';
import type { TPermissionMode } from '@robota-sdk/agent-core';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';

/** Switch the mode, or the refusal to show when the session will not enter it. */
export function tryWritePermissionMode(
  context: ICommandHostAdapterAccess & ICommandHostSessionAccess,
  mode: TPermissionMode,
): ICommandResult | undefined {
  try {
    writeCommandPermissionMode(context, mode);
    return undefined;
  } catch (error) {
    return { message: error instanceof Error ? error.message : String(error), success: false };
  }
}

function executeRetry(
  context: ICommandHostAdapterAccess & ICommandHostSessionAccess,
  args: string,
): ICommandResult {
  const position = Number(args.trim().split(/\s+/)[1]);
  const denial = retryCommandPermissionDenial(context, position);
  if (denial === undefined) {
    return {
      message:
        'Usage: /permissions retry <n>, where <n> numbers a call blocked by the auto-mode ' +
        'classifier in /permissions.',
      success: false,
    };
  }
  const call =
    denial.argument !== undefined ? `${denial.toolName}(${denial.argument})` : denial.toolName;
  return {
    message: `${call} will run once, without the classifier, when the model tries it again.`,
    success: true,
  };
}

/**
 * `remove <scope> <kind> <rule>`; the rule is the rest of the line from its first character that is
 * no space, for it may hold spaces.
 */
const REMOVE_ARGUMENTS = /^remove\s+(\S+)\s+(allow|deny|ask)\s+(\S.*)$/su;

function parseRuleRemoval(args: string): IPermissionRuleRemoval | undefined {
  const match = REMOVE_ARGUMENTS.exec(args.trim());
  if (match === null) return undefined;
  const [, scope, kind, pattern] = match;
  return { scope, kind, pattern } as IPermissionRuleRemoval;
}

/**
 * Delete one rule from the settings file that declares it. A surface that offers the deletion runs
 * this command for it, so that whatever refuses the command refuses the deletion.
 */
function executeRemove(context: ICommandHostAdapterAccess, args: string): ICommandResult {
  const removal = parseRuleRemoval(args);
  if (removal === undefined) {
    return {
      message:
        'Usage: /permissions remove <scope> <allow|deny|ask> <rule>, with the scope and the rule ' +
        'as /permissions lists them.',
      success: false,
    };
  }
  const rules = context.getCommandHostAdapters?.().permissionRules;
  if (rules?.removeRule === undefined) {
    return { message: 'Permission rules cannot be changed on this host.', success: false };
  }
  const { scope, kind, pattern } = removal;
  const rule = `${kind} rule "${pattern}"`;
  const removed = rules.removeRule(removal);
  // One scope may be read from several files, of which the host changes one, and a rule may stand in
  // more than one file.
  const declaredIn = rules.readLayers().filter((layer) => layer[kind].includes(pattern));
  if (!removed) {
    const files = declaredIn.filter((layer) => layer.scope === scope).map((layer) => layer.source);
    return {
      message:
        files.length > 0
          ? `This host does not change ${files.join(', ')}. Delete the ${rule} by editing the file.`
          : `There is no ${rule} in the ${scope} settings.`,
      success: false,
    };
  }
  const others = declaredIn.map((layer) => layer.source).join(', ');
  const effect =
    declaredIn.length > 0
      ? `It still applies, because it also stands in ${others}.`
      : 'Sessions that start from now on do not have it; this one keeps it.';
  return { message: `Removed the ${rule} from the ${scope} settings. ${effect}`, success: true };
}

export function executePermissionsCommand(
  context: ICommandHostAdapterAccess & ICommandHostSessionAccess,
  args: string,
): ICommandResult {
  const arg = parsePermissionModeArgument(args);
  if (arg === 'retry') return executeRetry(context, args);
  if (arg === 'remove') return executeRemove(context, args);
  if (arg !== undefined) {
    if (!isPermissionMode(arg)) {
      return {
        message: formatInvalidPermissionModeMessage(),
        success: false,
      };
    }

    const refused = tryWritePermissionMode(context, arg);
    if (refused !== undefined) return refused;
    const state = readCommandPermissionsState(context);
    return {
      message: `Permission mode set to: ${arg}\n${formatCommandPermissionsMessage(state)}`,
      success: true,
      data: {
        mode: state.mode,
        sessionAllowed: state.sessionAllowed,
      },
    };
  }

  const state = readCommandPermissionsState(context);
  return {
    message: formatCommandPermissionsMessage(state),
    success: true,
    data: {
      mode: state.mode,
      sessionAllowed: state.sessionAllowed,
    },
  };
}
