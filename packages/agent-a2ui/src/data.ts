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
  if ('data' in part) return part.data;
  if (
    'content' in part &&
    part.content &&
    typeof part.content === 'object' &&
    '$case' in part.content &&
    part.content.$case === 'data' &&
    'value' in part.content
  ) {
    return part.content.value;
  }
  throw new Error('Missing data in the A2UI part.');
}
