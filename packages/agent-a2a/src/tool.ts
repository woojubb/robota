import { FunctionTool } from '@robota-sdk/agent-core';

import type { IA2AAgent, TA2AReply } from './index.js';

export interface IA2AToolPolicy {
  name: string;
  description: string;
  approve: (text: string) => boolean | Promise<boolean>;
}

/** Register only the host's chosen tool contract. A card cannot supply tool instructions or grants. */
export function createA2ATool(
  remote: Pick<IA2AAgent, 'send'>,
  policy: IA2AToolPolicy,
): FunctionTool {
  return FunctionTool.fromResult(
    {
      name: policy.name,
      description: policy.description,
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The exact text to send to the remote agent.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
    },
    async ({ text }, context) => {
      context?.signal?.throwIfAborted();
      if (typeof text !== 'string' || !text.trim() || !(await policy.approve(text))) {
        return { success: false, error: 'A2A delegation was not approved.' };
      }
      context?.signal?.throwIfAborted();
      let answer: TA2AReply;
      try {
        answer = await remote.send(text, { signal: context?.signal });
      } catch {
        context?.signal?.throwIfAborted();
        return { success: false, error: 'A2A request failed.' };
      }
      context?.signal?.throwIfAborted();
      if (answer.kind === 'task' && answer.state !== 'completed') {
        return { success: false, error: 'A2A task is ' + answer.state, data: { ...answer } };
      }
      return { success: true, data: { ...answer } };
    },
  );
}
