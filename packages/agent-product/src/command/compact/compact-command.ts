import { compactCommandContext } from '@robota-sdk/agent-framework';

import { formatContextChange } from '../context/context-usage-format.js';

import type {
  ICommandHostContextWindow,
  ICommandHostSessionAccess,
} from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';

function parseInstructions(args: string): string | undefined {
  const instructions = args.trim();
  return instructions.length > 0 ? instructions : undefined;
}

export async function executeCompactCommand(
  context: ICommandHostContextWindow & ICommandHostSessionAccess,
  args: string,
): Promise<ICommandResult> {
  const result = await compactCommandContext(context, parseInstructions(args));
  const { before, after, beforeMessageCount, afterMessageCount } = result;
  const removedMessages = beforeMessageCount - afterMessageCount;
  const removedPercent =
    beforeMessageCount > 0 ? Math.round((removedMessages / beforeMessageCount) * 100) : 0;
  const message = [
    'Context compacted.',
    `  Removed messages: ${removedMessages} (${removedPercent}% of total)`,
    `  Context: ${formatContextChange(before, after)}`,
  ].join('\n');
  return {
    message,
    success: true,
    data: { before, after, beforeMessageCount, afterMessageCount },
  };
}
