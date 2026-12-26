import { inspectUserLocalStorage } from '@robota-sdk/agent-framework';

import { USER_LOCAL_COMMAND_USAGE } from './user-local-command-constants.js';
import { executeMemoryCommand } from './user-local-memory-command.js';

import type { IFileSystemAsync } from '@robota-sdk/agent-core';
import type { ICommandHostWorkspace } from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';
export {
  USER_LOCAL_COMMAND_ARGUMENT_HINT,
  USER_LOCAL_COMMAND_DESCRIPTION,
  USER_LOCAL_COMMAND_USAGE,
} from './user-local-command-constants.js';

type TUserLocalOutputFormat = 'text' | 'json';

/**
 * What `/user-local` answers on a host that supplied no file system: the storage root is a
 * directory it could neither list nor write, so there is nothing to inspect or change.
 */
const USER_LOCAL_UNAVAILABLE_MESSAGE =
  '/user-local is unavailable on this host: it supplies no file system.';

export interface IUserLocalDirectCommandOptions {
  readonly cwd: string;
  readonly storageRoot: string;
  /**
   * The files the command reads and writes through; a Node host passes `NodeFileSystemAsync` from
   * `@robota-sdk/agent-framework/node`. Absent, the command answers that it is unavailable.
   */
  readonly fsAsync?: IFileSystemAsync;
  readonly argv: readonly string[];
  readonly format?: string;
  readonly summary?: string;
  readonly source?: string;
}

/** What a direct run answers, and the output format its arguments asked for. */
export interface IUserLocalDirectCommandResult extends ICommandResult {
  /**
   * The format the command read from `argv` and the `format` option, so that a caller which treats
   * JSON differently need not read the arguments again. `text` when they ask for a format the
   * command does not have. It is what was asked for, not what `message` holds: a run that fails, and
   * one that sets, disables or deletes a memory item, answers with a sentence in either format.
   */
  readonly format: TUserLocalOutputFormat;
}

interface IParsedUserLocalCommand {
  readonly target?: string;
  readonly action?: string;
  readonly positional: readonly string[];
  readonly format: TUserLocalOutputFormat;
  readonly summary?: string;
  readonly source?: string;
}

interface IParsedUserLocalOption {
  readonly format?: string;
  readonly summary?: string;
  readonly source?: string;
  readonly nextIndex: number;
}

function parseOutputFormat(value: string | undefined): TUserLocalOutputFormat {
  if (value === undefined || value === 'text') {
    return 'text';
  }
  if (value === 'json') {
    return 'json';
  }
  throw new Error(`Unsupported user-local output format: ${value}`);
}

function parseUserLocalOption(
  arg: string,
  argv: readonly string[],
  index: number,
): IParsedUserLocalOption | null {
  if (arg === '--format') {
    return { format: argv[index + 1], nextIndex: index + 1 };
  }
  if (arg.startsWith('--format=')) {
    return { format: arg.slice('--format='.length), nextIndex: index };
  }
  if (arg === '--summary') {
    return { summary: argv[index + 1], nextIndex: index + 1 };
  }
  if (arg.startsWith('--summary=')) {
    return { summary: arg.slice('--summary='.length), nextIndex: index };
  }
  if (arg === '--source') {
    return { source: argv[index + 1], nextIndex: index + 1 };
  }
  if (arg.startsWith('--source=')) {
    return { source: arg.slice('--source='.length), nextIndex: index };
  }
  return null;
}

function parseUserLocalArgs(
  argv: readonly string[],
  directOptions: {
    readonly format?: string;
    readonly summary?: string;
    readonly source?: string;
  } = {},
): IParsedUserLocalCommand {
  let format = directOptions.format;
  let summary = directOptions.summary;
  let source = directOptions.source;
  const positional: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const option = parseUserLocalOption(arg, argv, index);
    if (option !== null) {
      format = option.format ?? format;
      summary = option.summary ?? summary;
      source = option.source ?? source;
      index = option.nextIndex;
      continue;
    }
    positional.push(arg);
  }

  return {
    target: positional[0],
    action: positional[1],
    positional: positional.slice(2),
    format: parseOutputFormat(format),
    summary,
    source,
  };
}

function splitRawArgs(rawArgs: string): readonly string[] {
  return rawArgs.trim().split(/\s+/).filter(Boolean);
}

function formatStorageInspectionText(
  root: string,
  categories: readonly { category: string }[],
): string {
  const categoryLines = categories.map((item) => `- ${item.category}`);
  return [`User-local storage root: ${root}`, 'Categories:', ...categoryLines].join('\n');
}

async function executeStorageCommand(
  cwd: string,
  storageRoot: string,
  fsAsync: IFileSystemAsync,
  parsed: IParsedUserLocalCommand,
): Promise<ICommandResult> {
  if ((parsed.action ?? 'list') !== 'list') {
    return {
      message: USER_LOCAL_COMMAND_USAGE,
      success: false,
    };
  }

  const inspection = await inspectUserLocalStorage({
    activeRepositoryRoot: cwd,
    storageRoot,
    fsAsync,
  });
  return {
    message:
      parsed.format === 'json'
        ? JSON.stringify(inspection, null, 2)
        : formatStorageInspectionText(inspection.root, inspection.categories),
    success: true,
    data: {
      root: inspection.root,
      categories: inspection.categories,
      inspection,
    },
  };
}

async function executeParsedUserLocalCommand(
  cwd: string,
  storageRoot: string,
  fsAsync: IFileSystemAsync | undefined,
  parsed: IParsedUserLocalCommand,
): Promise<ICommandResult> {
  if (fsAsync === undefined) {
    return { message: USER_LOCAL_UNAVAILABLE_MESSAGE, success: false };
  }
  if (parsed.target === 'storage') {
    return executeStorageCommand(cwd, storageRoot, fsAsync, parsed);
  }
  if (parsed.target === 'memory') {
    return executeMemoryCommand(cwd, storageRoot, fsAsync, parsed);
  }
  return {
    message: USER_LOCAL_COMMAND_USAGE,
    success: false,
  };
}

function formatCommandErrorMessage(errorMessage: string): string {
  if (errorMessage.includes('ENOENT')) {
    return 'User-local memory item not found.';
  }
  return errorMessage;
}

export async function executeUserLocalDirectCommand(
  options: IUserLocalDirectCommandOptions,
): Promise<IUserLocalDirectCommandResult> {
  let format: TUserLocalOutputFormat = 'text';
  try {
    const parsed = parseUserLocalArgs(options.argv, {
      format: options.format,
      summary: options.summary,
      source: options.source,
    });
    format = parsed.format;
    const result = await executeParsedUserLocalCommand(
      options.cwd,
      options.storageRoot,
      options.fsAsync,
      parsed,
    );
    return { ...result, format };
  } catch (error) {
    return {
      message: formatCommandErrorMessage(error instanceof Error ? error.message : String(error)),
      success: false,
      format,
    };
  }
}

export async function executeUserLocalCommand(
  context: ICommandHostWorkspace,
  rawArgs: string,
  storageRoot: string,
  fsAsync?: IFileSystemAsync,
): Promise<ICommandResult> {
  try {
    return await executeParsedUserLocalCommand(
      context.getCwd(),
      storageRoot,
      fsAsync,
      parseUserLocalArgs(splitRawArgs(rawArgs)),
    );
  } catch (error) {
    return {
      message: formatCommandErrorMessage(error instanceof Error ? error.message : String(error)),
      success: false,
    };
  }
}
