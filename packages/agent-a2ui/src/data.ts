import { AgentToRendererMessageSchema } from '@a2ui/web_core/v1_0';
import type { AgentToRendererMessage } from '@a2ui/web_core/v1_0';

export function parseMessage(input: unknown): AgentToRendererMessage {
  const message = AgentToRendererMessageSchema.parse(input);
  // The generated schema treats an unconstrained value as optional. Only explicit null deletes data.
  if ('updateDataModel' in message && message.updateDataModel.value === undefined) {
    throw new Error('A2UI data updates require a value.');
  }
  return message;
}

export const A2UI_MIME_TYPE = 'application/a2ui+json';

export function list(input: unknown): unknown[] {
  if (!Array.isArray(input) || !input.length)
    throw new Error('Expected a non-empty A2UI message list.');
  return input;
}

export function dataOf(part: unknown): unknown {
  if (
    !part ||
    typeof part !== 'object' ||
    !('metadata' in part) ||
    !part.metadata ||
    typeof part.metadata !== 'object' ||
    !('mimeType' in part.metadata) ||
    part.metadata.mimeType !== A2UI_MIME_TYPE
  )
    return undefined;
  if ('data' in part && part.data !== undefined) return part.data;
  if (
    'content' in part &&
    part.content &&
    typeof part.content === 'object' &&
    '$case' in part.content &&
    part.content.$case === 'data' &&
    'value' in part.content &&
    part.content.value !== undefined
  ) {
    return part.content.value;
  }
  throw new Error('Missing data in the A2UI part.');
}
