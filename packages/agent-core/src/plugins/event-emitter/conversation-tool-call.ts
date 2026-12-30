import type { IPluginExecutionResult } from '../../abstracts/abstract-plugin-types';

export type TConversationToolCallData = {
  id: string;
  name: string;
  arguments: string;
  result: string;
};

/** Shared text fields for conversation events, including zero and negative decisions. */
export function conversationToolCallData(
  call: NonNullable<IPluginExecutionResult['toolCalls']>[number],
): TConversationToolCallData {
  return {
    id: call.id ?? '',
    name: call.name ?? '',
    arguments: JSON.stringify(call.arguments ?? {}),
    result: String(call.result ?? ''),
  };
}
