import { utf8ByteLength } from '@robota-sdk/agent-core';

import { createLineCutter } from './line-cutter.js';

import type { IBackgroundTaskLogCursor, IBackgroundTaskLogPage } from './types.js';

const DEFAULT_TRUNCATION_MARKER = '\n[output truncated]\n';

export const DEFAULT_BACKGROUND_TASK_LOG_PAGE_SIZE = 200;

export interface ILimitedOutputCapture {
  appendOutput(text: string): void;
  getOutput(): string;
}

export interface ICreateLimitedOutputCaptureOptions {
  limitBytes: number;
  truncationMarker?: string;
}

export function createLimitedOutputCapture(
  options: ICreateLimitedOutputCaptureOptions,
): ILimitedOutputCapture {
  const chunks: string[] = [];
  let capturedBytes = 0;
  let truncated = false;
  const truncationMarker = options.truncationMarker ?? DEFAULT_TRUNCATION_MARKER;

  return {
    appendOutput(text: string): void {
      if (truncated) return;
      const remaining = options.limitBytes - capturedBytes;
      const byteLength = utf8ByteLength(text);
      if (byteLength <= remaining) {
        chunks.push(text);
        capturedBytes += byteLength;
        return;
      }
      const allowed = sliceUtf8ByByteLength(text, Math.max(remaining, 0));
      if (allowed.length > 0) {
        chunks.push(allowed);
      }
      chunks.push(truncationMarker);
      truncated = true;
    },
    getOutput(): string {
      return chunks.join('');
    },
  };
}

export function appendPrefixedLogLines(lines: string[], source: string, text: string): void {
  for (const line of text.split(/\r?\n/)) {
    if (line.length > 0) {
      lines.push(`[${source}] ${line}`);
    }
  }
}

/**
 * Turns one output stream into log entries, wherever the pipe cut it into chunks: one entry per line,
 * and one per piece of a line that is longer than an entry may be.
 */
export interface ILogLineAssembler {
  /** Log the entries this chunk completes. Returns its text, less a character the chunk leaves unfinished. */
  push(chunk: Uint8Array): string;
  /** Log what the stream ended on without a newline. Returns the text no chunk completed. */
  flush(): string;
  /** The entry still being written, as the log will show it. */
  unfinishedLine(): string | undefined;
}

export function createLogLineAssembler(lines: string[], source: string): ILogLineAssembler {
  // Not Node's StringDecoder: this module is part of the platform-neutral entry.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const cutter = createLineCutter((piece, endsLine) =>
    appendPrefixedLogLines(lines, source, endsLine ? `${piece}\n` : piece),
  );

  return {
    push(chunk: Uint8Array): string {
      const text = decoder.decode(chunk, { stream: true });
      cutter.push(text);
      return text;
    },
    flush(): string {
      const text = decoder.decode();
      cutter.push(text);
      cutter.flush();
      return text;
    },
    unfinishedLine(): string | undefined {
      const text = cutter.unfinished();
      return text.length > 0 ? `[${source}] ${text}` : undefined;
    },
  };
}

export function createBackgroundTaskLogPage(
  taskId: string,
  lines: readonly string[],
  cursor?: IBackgroundTaskLogCursor,
  pageSize = DEFAULT_BACKGROUND_TASK_LOG_PAGE_SIZE,
): IBackgroundTaskLogPage {
  const offset = cursor?.offset ?? 0;
  const nextOffset = Math.min(offset + pageSize, lines.length);
  return {
    taskId,
    cursor,
    nextCursor: nextOffset < lines.length ? { offset: nextOffset } : undefined,
    lines: lines.slice(offset, nextOffset),
  };
}

/**
 * A page of a log whose streams may stand inside a line. The page that reaches the end also shows
 * each unfinished entry, after the finished ones, but no cursor counts it: a reader who reads on from
 * its last cursor meets that entry whole, once, however much the other stream has logged meanwhile.
 */
export function createStreamingTaskLogPage(
  taskId: string,
  lines: readonly string[],
  streams: readonly ILogLineAssembler[],
  cursor?: IBackgroundTaskLogCursor,
): IBackgroundTaskLogPage {
  const page = createBackgroundTaskLogPage(taskId, lines, cursor);
  if (page.nextCursor !== undefined) return page;
  const unfinished = streams
    .map((stream) => stream.unfinishedLine())
    .filter((line) => line !== undefined);
  return { ...page, lines: [...page.lines, ...unfinished] };
}

function sliceUtf8ByByteLength(text: string, limitBytes: number): string {
  let usedBytes = 0;
  let endIndex = 0;
  for (const char of text) {
    const byteLength = utf8ByteLength(char);
    if (usedBytes + byteLength > limitBytes) {
      break;
    }
    usedBytes += byteLength;
    endIndex += char.length;
  }
  return text.slice(0, endIndex);
}
