import type { IToolCall } from '@robota-sdk/agent-core';

export interface IProjectionOptions {
  final: boolean;
}

export interface IToolProjectionState {
  visibleParts: string[];
  toolCalls: IToolCall[];
  rawToolCallTextParts: string[];
  removedToolCallText: boolean;
}

export function createProjectionState(): IToolProjectionState {
  return {
    visibleParts: [],
    toolCalls: [],
    rawToolCallTextParts: [],
    removedToolCallText: false,
  };
}

/** A partial marker can still become a control sequence only at the end of the input. */
export function partialMarkerLength(text: string, marker: string): number {
  for (let length = Math.min(text.length, marker.length - 1); length > 0; length -= 1) {
    if (marker.startsWith(text.slice(-length))) return length;
  }
  return 0;
}

/** Copy visible text up to the next complete marker. Hold a possible split marker until more input. */
export function appendUntilMarker(
  visibleParts: string[],
  text: string,
  cursor: number,
  marker: string,
  options: IProjectionOptions,
): number {
  const next = text.indexOf(marker, cursor);
  const tail = text.slice(cursor, next === -1 ? undefined : next);
  const held = next === -1 && !options.final ? partialMarkerLength(tail, marker) : 0;
  if (tail.length > held) visibleParts.push(tail.slice(0, tail.length - held));
  return next;
}
