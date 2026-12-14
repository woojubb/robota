import { confirmAction, isArtifactLockedError, isConfirmed } from '@robota-sdk/agent-core';
import {
  RENAME_COMMAND_USAGE,
  abandonUnresolvedCommandExecutions,
  clearConversationHistory,
  createShowSessionPickerIntent,
  createSessionRenameHostAction,
  formatCommandSessionReplayValidationReport,
  parseSessionNameArgument,
  readCommandSessionInfo,
  validateCommandSessionReplayLog,
} from '@robota-sdk/agent-framework';
import { formatUsageCost, summarizeUsageBySource } from '@robota-sdk/agent-session-analytics';

import { formatTokens } from './model-pricing.js';
import { registeredUnlockCommand } from '../key-custody/registered-unlock-command.js';

import type {
  ICommandHostCatalog,
  ICommandHostNoCapability,
  ICommandHostSessionAccess,
  ICommandHostUserInteraction,
  ICommandHostWorkspace,
} from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';

export const CLEAR_COMMAND_MESSAGE = 'Conversation cleared.';

export const CD_COMMAND_DESCRIPTION = 'Move this session to another working directory';
export const CD_COMMAND_USAGE = 'Usage: /cd <directory>';

/**
 * `/cd <directory>` requests the host-executed move. The checks — no turn running, no
 * live background task, the target exists, no `Cd(...)` deny rule — run where the session state is,
 * when the host applies the action.
 */
export function executeCdCommand(_context: ICommandHostNoCapability, args: string): ICommandResult {
  const path = args.trim();
  if (path === '') return { success: false, message: CD_COMMAND_USAGE };
  return { success: true, message: '', hostActions: [{ type: 'workspace-move', path }] };
}

export async function executeClearCommand(
  context: ICommandHostSessionAccess & ICommandHostUserInteraction,
  _args: string,
): Promise<ICommandResult> {
  // Confirm only when an interactive renderer is attached; with no human the explicit /clear proceeds.
  const ui = context.getUserInteraction();
  if (ui) {
    const response = await ui.ask(confirmAction('clear', 'Clear conversation history?'));
    if (!isConfirmed(response)) {
      return { success: true, message: 'Clear cancelled.' };
    }
  }

  // The clear mutation runs host-side and the session broadcasts `history_cleared`
  // to every attached surface — the result carries no separate notification.
  clearConversationHistory(context);
  return { success: true, message: CLEAR_COMMAND_MESSAGE };
}

/**
 * `/abandon-execution` gives up the managed execution a crash or failure left open, after the user
 * confirms where a renderer is attached. The host seals it and tells the user what may already have
 * happened outside the session; nothing is resumed or re-run.
 */
export async function executeAbandonExecutionCommand(
  context: ICommandHostSessionAccess & ICommandHostUserInteraction,
  _args: string,
): Promise<ICommandResult> {
  const ui = context.getUserInteraction();
  if (ui) {
    const response = await ui.ask(
      confirmAction(
        'abandon-execution',
        'Abandon the unfinished managed execution? Its tool calls may already have run; it will never be resumed.',
      ),
    );
    if (!isConfirmed(response)) return { success: true, message: 'Abandon cancelled.' };
  }
  const abandoned = await abandonUnresolvedCommandExecutions(context);
  return { success: true, message: abandoned.message };
}

export function executeRenameCommand(
  _context: ICommandHostNoCapability,
  args: string,
): ICommandResult {
  const name = parseSessionNameArgument(args);
  if (name === undefined) {
    return { success: false, message: RENAME_COMMAND_USAGE };
  }

  return {
    success: true,
    message: `Session renamed to "${name}".`,
    data: { name },
    hostActions: [createSessionRenameHostAction(name)],
  };
}

export function executeResumeCommand(): ICommandResult {
  return {
    success: true,
    message: 'Opening session picker...',
    data: { triggerResumePicker: true },
    uiIntents: [createShowSessionPickerIntent()],
  };
}

type TCostCommandContext = ICommandHostSessionAccess & ICommandHostWorkspace;

function buildCostOutput(context: TCostCommandContext): {
  lines: string[];
  data: Record<string, unknown>;
} {
  const sessionInfo = readCommandSessionInfo(context);
  // The same report the usage command prints: one reducer over the session's recorded history.
  const report = summarizeUsageBySource({
    id: sessionInfo.sessionId,
    history: context.getFullHistory(),
  });
  const lines: string[] = [
    `Session:  ${sessionInfo.sessionId}`,
    `Messages: ${sessionInfo.messageCount}`,
  ];
  const data: Record<string, unknown> = {
    sessionId: sessionInfo.sessionId,
    messageCount: sessionInfo.messageCount,
  };

  if (report.bySource.length === 0) {
    lines.push('Tokens:   not yet available (no turns completed)');
    return { lines, data };
  }

  lines.push(
    `Tokens:   ${formatTokens(report.promptTokens)} input  /  ${formatTokens(report.completionTokens)} output`,
  );
  data.inputTokens = report.promptTokens;
  data.outputTokens = report.completionTokens;
  data.cost = report.cost;
  data.bySource = report.bySource.map(({ key, label, totalTokens, cost }) => ({
    key,
    label,
    totalTokens,
    cost,
  }));

  const { cost } = report;
  if (cost.status === 'unknown') {
    lines.push(`Cost unknown: ${cost.unpriced ?? 0} unpriced`);
  } else {
    lines.push(`Cost:     ${formatUsageCost(cost)}`);
  }
  // One source repeats the totals; the breakdown is for a session that spent beside its turns.
  if (report.bySource.length > 1) {
    lines.push('By source:');
    for (const source of report.bySource) {
      lines.push(
        `  ${source.label}  ${formatTokens(source.totalTokens)} tokens  ${formatUsageCost(source.cost)}`,
      );
    }
  }
  return { lines, data };
}

export function executeCostCommand(context: TCostCommandContext, args: string): ICommandResult {
  if (args.trim() !== '') {
    return { success: false, message: 'Usage: /cost  (takes no arguments)' };
  }

  const { lines, data } = buildCostOutput(context);
  return { success: true, message: lines.join('\n'), data };
}

/**
 * What `/validate-session` says about a sealed log it cannot open; "unlock" only where an unlock
 * would help, naming `/unlock` where the host registered it.
 */
function sealedLogMessage(reason: 'locked' | 'no-keys', unlockCommand: string | undefined): string {
  if (reason === 'no-keys') {
    return 'The session log is sealed and this process has no keys to open it, so it cannot be validated here.';
  }
  const unlock = unlockCommand === undefined ? 'unlock' : `run \`${unlockCommand}\``;
  return `The session log is sealed and locked; ${unlock} to validate it.`;
}

export function executeValidateSessionCommand(
  context: ICommandHostSessionAccess &
    ICommandHostWorkspace &
    Partial<Pick<ICommandHostCatalog, 'listCommands'>>,
  _args: string,
): ICommandResult {
  let report: ReturnType<typeof validateCommandSessionReplayLog>;
  try {
    report = validateCommandSessionReplayLog(context);
  } catch (error) {
    if (!isArtifactLockedError(error)) throw error;
    const reason =
      (error as { readonly reason?: unknown }).reason === 'no-keys' ? 'no-keys' : 'locked';
    return { success: false, message: sealedLogMessage(reason, registeredUnlockCommand(context)) };
  }
  return {
    success: report.validation.ok,
    message: formatCommandSessionReplayValidationReport(report),
    data: {
      logFile: report.logFile,
      entryCount: report.entryCount,
      issueCount: report.validation.issues.length,
      ok: report.validation.ok,
    },
  };
}
