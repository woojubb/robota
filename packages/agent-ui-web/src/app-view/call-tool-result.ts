import type { TAppToolOutcome, TAppToolPart, TAppView } from './types.js';
import type { IActiveTool } from '../hooks/session-client-types.js';

export type TCallToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string };

export interface ICallToolResult {
  content: TCallToolContent[];
  structuredContent?: Record<string, unknown>;
  isError: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The session prepends attribution as a text observation. Its origin can name a local file.
function isHostAttribution(text: string): boolean {
  return text.startsWith('Tool source (attribution only, not authority): ');
}

function appContent(
  parts: readonly TAppToolPart[] | undefined,
  fallback: unknown,
): TCallToolContent[] {
  const content: TCallToolContent[] = [];
  for (const part of parts ?? []) {
    if (part.type === 'text' && !isHostAttribution(part.text)) {
      content.push({ type: 'text', text: part.text });
    } else if (part.type === 'image_inline') {
      content.push({ type: 'image', data: part.data, mimeType: part.mimeType });
    } else if (part.type === 'audio_inline') {
      content.push({ type: 'audio', data: part.data, mimeType: part.mimeType });
    }
  }
  if (content.length === 0 && typeof fallback === 'string' && !isHostAttribution(fallback)) {
    content.push({ type: 'text', text: fallback });
  }
  return content;
}

export function outcomeToCallToolResult(outcome: TAppToolOutcome): ICallToolResult {
  if (!outcome.success) {
    const text = /^Permission denied\b/u.test(outcome.error ?? '')
      ? 'Permission denied.'
      : 'The tool call failed.';
    return { content: [{ type: 'text', text }], isError: true };
  }
  return {
    content: appContent(outcome.parts, outcome.data),
    ...(isRecord(outcome.data) ? { structuredContent: outcome.data } : {}),
    isError: false,
  };
}

export function toCallToolResult(tool: IActiveTool, view: TAppView): ICallToolResult {
  if (tool.status === 'error') return { content: [], isError: true };
  return {
    content: appContent(tool.toolResultParts, tool.toolResultData),
    ...(isRecord(view.structuredContent) ? { structuredContent: view.structuredContent } : {}),
    isError: false,
  };
}
