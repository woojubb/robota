import type { IAssistantMessage, IToolCall } from '@robota-sdk/agent-core';

export interface IResponsesFunctionCallInput {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
}

export interface IResponsesFunctionCallOutputItem extends IResponsesFunctionCallInput {
  id?: string;
  status?: string;
}

type TAssistantInput = { role: 'assistant'; content: string } | IResponsesFunctionCallInput;

/** Encode a normalized assistant turn after the adapter has checked for native continuation items. */
export function assistantInput(message: IAssistantMessage): TAssistantInput[] {
  const items: TAssistantInput[] = [];
  if (message.content) items.push({ role: 'assistant', content: message.content });
  for (const call of message.toolCalls ?? []) {
    items.push({
      type: 'function_call',
      call_id: call.id,
      name: call.function.name,
      arguments: call.function.arguments,
    });
  }
  if (items.length === 0) items.push({ role: 'assistant', content: '' });
  return items;
}

export function isFunctionCallOutputItem(item: {
  type: string;
}): item is IResponsesFunctionCallOutputItem {
  return (
    item.type === 'function_call' &&
    'call_id' in item &&
    typeof item.call_id === 'string' &&
    'name' in item &&
    typeof item.name === 'string' &&
    'arguments' in item &&
    typeof item.arguments === 'string'
  );
}

export function convertFunctionCall(item: IResponsesFunctionCallOutputItem): IToolCall {
  return {
    id: item.call_id,
    type: 'function',
    function: { name: item.name, arguments: item.arguments },
  };
}

export function extractFunctionToolCalls(output: readonly { type: string }[]): IToolCall[] {
  return output.filter(isFunctionCallOutputItem).map(convertFunctionCall);
}
