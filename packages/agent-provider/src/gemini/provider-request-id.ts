import type { GenerateContentResponse } from '@google/genai';

/**
 * Read the server's own response ID off a Gemini `GenerateContentResponse`, never a fabricated
 * one. `responseId` is the encoding of the event ID Gemini assigns to each response, including
 * each chunk of a streamed one.
 */
export function readGeminiResponseId(response: GenerateContentResponse | undefined): string | undefined {
  const id = response?.responseId;
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}
