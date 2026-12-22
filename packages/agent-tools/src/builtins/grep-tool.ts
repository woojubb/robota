/**
 * GrepTool — recursive regex content search.
 *
 * Supports three output modes:
 * - files_with_matches (default): return only file paths that contain a match
 * - content: return matching lines with optional context lines
 * - count: return per-file match counts as "path:count" rows
 *
 * headLimit caps the number of result lines; excess is truncated with a marker.
 *
 * When a containment root is configured the search is confined to it. Grep is the most
 * disclosing of the file tools — `content` mode returns the matching LINES — so it must be contained
 * at least as strictly as `Read`, which it could otherwise stand in for.
 */

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';

import { z } from 'zod';
import { ToolExecutionError } from '@robota-sdk/agent-core';

import { collectFiles } from './grep-search.js';
import { withDiskSearchNotice } from './editor-files.js';
import { IsolatedGrepSearch } from './isolated-grep-search.js';
import { resolveSearchRoot } from './path-guard.js';
import { createZodFunctionTool } from '../implementations/function-tool';

import type { IContainedBuiltinToolOptions } from './tool-options.js';
import type { IToolInvocationResult } from '../types/tool-result.js';
import type { FunctionTool } from '@robota-sdk/agent-core';

// Defining a tool and telling the permission system what it does arrive together.
import '../tool-permission-profiles.js';

const GrepSchema = z.object({
  pattern: z.string().describe('The regular expression pattern to search for in file contents'),
  path: z
    .string()
    .optional()
    .describe('File or directory to search in. Defaults to the current working directory'),
  glob: z
    .string()
    .optional()
    .describe(
      'Glob pattern to filter files (e.g. "*.ts", "*.{ts,tsx}", "**/*.tsx", "!**/__tests__/**"). Only files matching this pattern will be searched. A glob without a folder part matches the file name in any folder; a glob with one matches the path below the searched folder, and a leading "!" excludes the files it matches',
    ),
  contextLines: z
    .number()
    .optional()
    .describe(
      'Number of context lines to show before and after each match. Only applies when outputMode is "content". Default: 0',
    ),
  outputMode: z
    .enum(['files_with_matches', 'content', 'count'])
    .optional()
    .describe(
      'Output mode: "files_with_matches" shows only file paths (default), "content" shows matching lines with context, "count" shows per-file match counts',
    ),
  headLimit: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Maximum number of result lines (file paths, content lines, or count rows) to return. Excess results are truncated with a marker line',
    ),
});

type TGrepArgs = z.infer<typeof GrepSchema>;

/** The matcher consumes one file at a time; keep only a few reads outstanding. */
const READ_CONCURRENCY_LIMIT = 8;
const MAX_GREP_FILE_BYTES = 4 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

/** A grep isolation failure is a hard tool failure, distinct from ordinary no-match/invalid-input results. */
export class GrepIsolationError extends ToolExecutionError {
  public constructor(public readonly reason: 'timeout' | 'cancelled' | 'limit' | 'failed') {
    super(
      `Grep search ${reason === 'timeout' ? 'timed out' : reason === 'cancelled' ? 'cancelled' : reason === 'limit' ? 'exceeded its byte limit' : 'worker failed'}`,
      'Grep',
    );
  }
}

async function grepFileTool(args: TGrepArgs, options: IGrepToolOptions): Promise<string> {
  const {
    pattern,
    path: searchPath,
    glob,
    contextLines = 0,
    outputMode = 'files_with_matches',
    headLimit,
  } = args;
  const containmentRoot = options.cwd;
  const { root: targetPath, error: rootError } = resolveSearchRoot(searchPath, containmentRoot);
  if (rootError) return rootError;

  try {
    new RegExp(pattern);
  } catch {
    const result: IToolInvocationResult = {
      success: false,
      output: '',
      error: `Invalid regex pattern: ${pattern}`,
    };
    return JSON.stringify(result);
  }

  // Determine whether targetPath is a file or directory
  let targetStat: Awaited<ReturnType<typeof stat>>;
  try {
    targetStat = await stat(targetPath);
  } catch {
    const result: IToolInvocationResult = {
      success: false,
      output: '',
      error: `Path not found: ${targetPath}`,
    };
    return JSON.stringify(result);
  }

  let files: string[];
  let filesTruncated = false;
  if (targetStat.isFile()) {
    files = [targetPath];
  } else {
    const collected = await collectFiles(targetPath, glob, containmentRoot);
    files = collected.files;
    filesTruncated = collected.truncated;
  }

  // A fixed number of readers prevents a directory's file count from creating
  // one promise per file. Result slots retain file-enumeration order.
  const search = new IsolatedGrepSearch(pattern, options.signal);
  const readAbort = new AbortController();
  const abortReads = (): void => readAbort.abort();
  options.signal?.addEventListener('abort', abortReads, { once: true });
  if (options.signal?.aborted) abortReads();
  let perFileMatches: string[][];
  try {
    if (readAbort.signal.aborted) throw new GrepIsolationError('cancelled');
    const orderedMatches = new Array<string[]>(files.length);
    let nextFile = 0;
    let failure: unknown;
    const readAndSearch = async (filePath: string): Promise<string[]> => {
          let content: string;
          try {
            const fileStat = await stat(filePath);
            if (fileStat.size > MAX_GREP_FILE_BYTES) throw new GrepIsolationError('limit');
            // A stream bounds each read and its signal can interrupt a pending read.
            // FileHandle.read has no AbortSignal, so it would weaken cancellation.
            const stream = createReadStream(filePath, {
              highWaterMark: READ_CHUNK_BYTES,
              signal: readAbort.signal,
            });
            const chunks: Buffer[] = [];
            let bytes = 0;
            try {
              for await (const chunk of stream) {
                if (readAbort.signal.aborted) throw new GrepIsolationError('cancelled');
                const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                bytes += buffer.length;
                if (bytes > MAX_GREP_FILE_BYTES) throw new GrepIsolationError('limit');
                chunks.push(buffer);
              }
            } finally {
              stream.destroy();
            }
            const buffer = Buffer.concat(chunks, bytes);
            // Skip binary files
            const checkLen = Math.min(buffer.length, 8192);
            let hasBinary = false;
            for (let i = 0; i < checkLen; i++) {
              if (buffer[i] === 0) {
                hasBinary = true;
                break;
              }
            }
            if (hasBinary) return [];
            content = buffer.toString('utf8');
          } catch (error) {
            if (error instanceof GrepIsolationError) throw error;
            if (readAbort.signal.aborted) throw new GrepIsolationError('cancelled');
            // allow-fallback: an unreadable file is skipped (pre-existing sequential
            // semantics — same as the old `continue`), not a logic fallback
            return [];
          }

          return search.search(content, filePath, contextLines, outputMode);
    };
    const worker = async (): Promise<void> => {
      while (failure === undefined && nextFile < files.length) {
        const index = nextFile++;
        try {
          orderedMatches[index] = await readAndSearch(files[index]);
        } catch (error) {
          if (failure === undefined) {
            failure = error;
            readAbort.abort();
            void search.stop(error instanceof Error ? error : new Error('Grep search failed'));
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY_LIMIT, files.length) }, worker));
    if (failure !== undefined) throw failure;
    perFileMatches = orderedMatches;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    throw error instanceof GrepIsolationError
      ? error
      : new GrepIsolationError(
          message.includes('timed out')
            ? 'timeout'
            : message.includes('cancelled')
              ? 'cancelled'
              : message.includes('byte limit')
                ? 'limit'
                : 'failed',
        );
  } finally {
    options.signal?.removeEventListener('abort', abortReads);
    await search.stop();
  }

  let outputBytes = 0;
  for (const matches of perFileMatches)
    for (const match of matches) {
      outputBytes += Buffer.byteLength(match, 'utf8') + 1;
      if (outputBytes > 4 * 1024 * 1024) throw new GrepIsolationError('limit');
    }
  const allOutputLines: string[] = perFileMatches.flat();

  let outputLines = allOutputLines;
  if (headLimit !== undefined && outputLines.length > headLimit) {
    const truncatedCount = outputLines.length - headLimit;
    outputLines = [
      ...outputLines.slice(0, headLimit),
      `(+${truncatedCount} more results truncated by headLimit)`,
    ];
  }
  if (filesTruncated) {
    outputLines = [
      ...outputLines,
      `[File enumeration stopped early; the search tree has more files than this tool scans in one call. Results may be incomplete — narrow the path or glob.]`,
    ];
  }

  const result: IToolInvocationResult = {
    success: true,
    output: withDiskSearchNotice(
      outputLines.length > 0 ? outputLines.join('\n') : '(no matches)',
      options,
    ),
  };
  return JSON.stringify(result);
}

/** The registered name of the shell tool this package's default assembly ships. */
const DEFAULT_SHELL_TOOL_NAME = 'Shell';

/** Options for the grep tool factory: containment root + description seam + shell-tool reference. */
export interface IGrepToolOptions extends IContainedBuiltinToolOptions {
  /** Cancels the isolated regex search and waits for its worker to exit. */
  signal?: AbortSignal;
  /**
   * Registered name of the shell tool the default description references (default: `Shell`).
   * Ignored when `description` overrides the text.
   */
  shellToolName?: string;
}

/** Build the default description, referencing the actually-registered shell tool by name. */
function buildGrepDescription(shellToolName: string): string {
  return `A powerful search tool built on regex matching.\n\nSupports full regex syntax (e.g., 'log.*Error', 'function\\\\s+\\\\w+'). Filter files with glob parameter (e.g., '*.js', '*.{ts,tsx}', '**/*.tsx', '!**/__tests__/**'). A glob without a folder part matches the file name in any folder; a glob with one matches the path below the searched folder, and a leading '!' excludes the files it matches.\n\nOutput modes: 'content' shows matching lines with context, 'files_with_matches' shows only file paths (default), 'count' shows per-file match counts.\n\nPrefer this tool over running grep or rg through the ${shellToolName} tool — it returns structured results directly.\n\nUse headLimit to control result size and save context space.`;
}

/**
 * Create a GrepTool instance — register with agent tools registry.
 */
export function createGrepTool(options: IGrepToolOptions): FunctionTool {
  return createZodFunctionTool(
    'Grep',
    options.description ?? buildGrepDescription(options.shellToolName ?? DEFAULT_SHELL_TOOL_NAME),
    GrepSchema,
    async (params) => {
      return grepFileTool(params, options);
    },
    { resultMode: 'invocation-json' },
  );
}
