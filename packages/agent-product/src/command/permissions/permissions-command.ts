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

/** `remove <scope> <kind> <rule>`; the rule is the rest of the line, for it may hold spaces. */
const REMOVE_ARGUMENTS = /^remove\s+(\S+)\s+(allow|deny|ask)\s+(.+)$/su;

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
  const removeRule = context.getCommandHostAdapters?.().permissionRules?.removeRule;
  if (removeRule === undefined) {
    return { message: 'Permission rules cannot be changed on this host.', success: false };
  }
  const { scope, kind, pattern } = removal;
  if (!removeRule(removal)) {
    return {
      message:
        `There is no ${kind} rule "${pattern}" in the ${scope} settings ` +
        'this host can change.',
      success: false,
    };
  }
  return {
    message:
      `Removed the ${kind} rule "${pattern}" from the ${scope} settings, ` +
      'for sessions that start from now on. This one keeps it.',
    success: true,
  };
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
