import type { ICliRuntimeContext } from './product/runtime-context.js';
import { executeUserLocalDirectCommand } from '@robota-sdk/agent-product/command';
import type { ITerminalOutput } from '@robota-sdk/agent-core';
import { NodeFileSystemAsync } from '@robota-sdk/agent-framework/node';
import { USER_LOCAL_COMMAND_WORD, subcommandWord, type IParsedCliArgs } from './utils/cli-args.js';
import { userLocalStorageRoot } from './product/user-paths.js';

/**
 * The format a run asks for, and its arguments without it. The command takes `--format` among the
 * arguments after a `--` as well, the last one counting, so it is read here once: what the command
 * prints and what it goes out through follow the same value.
 */
function takeFormat(
  given: readonly string[],
  option: string | undefined,
): { readonly argv: readonly string[]; readonly format: string | undefined } {
  const argv: string[] = [];
  let format = option;
  for (let index = 0; index < given.length; index += 1) {
    const argument = given[index]!;
    if (argument === '--format') format = given[(index += 1)] ?? format;
    else if (argument.startsWith('--format=')) format = argument.slice('--format='.length);
    // What follows one of these is its value, however it is spelled.
    else if (argument === '--summary' || argument === '--source') {
      argv.push(...given.slice(index, index + 2));
      index += 1;
    } else argv.push(argument);
  }
  return { argv, format };
}

export async function runUserLocalDirectCommandIfRequested(
  args: IParsedCliArgs,
  cwd: string,
  terminal: ITerminalOutput,
  runtime: ICliRuntimeContext,
): Promise<boolean> {
  if (subcommandWord(args) !== USER_LOCAL_COMMAND_WORD) {
    return false;
  }

  const { argv, format } = takeFormat(args.positional.slice(1), args.format);
  const result = await executeUserLocalDirectCommand({
    cwd,
    storageRoot: userLocalStorageRoot(runtime),
    fsAsync: new NodeFileSystemAsync(),
    argv,
    format,
    summary: args.summary,
    source: args.source,
  });
  const output = result.message.trimEnd();
  if (!result.success) {
    throw new Error(output);
  }
  // JSON is for the program that asked for it, which gets it as it is.
  if (format === 'json') terminal.write(`${output}\n`);
  else terminal.writeLine(output);
  return true;
}
