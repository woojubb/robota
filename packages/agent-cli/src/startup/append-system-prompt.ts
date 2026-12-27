import { exitDuringStartup } from '../modes/unread-pipe.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { writeTerminalError } from '../terminal-output/for-person.js';
import type { IParsedCliArgs } from '../utils/cli-args.js';

function readTaskFilePrompt(cwd: string, taskFile: string): string {
  const taskPath = resolve(cwd, taskFile);
  const content = readFileSync(taskPath, 'utf8').trim();
  if (content.length === 0) {
    throw new Error(`Task file is empty: ${taskFile}`);
  }
  return `Task file (${taskFile}):\n${content}`;
}

export function buildAppendSystemPrompt(cwd: string, args: IParsedCliArgs): string | undefined {
  const appendParts: string[] = [];
  if (args.appendSystemPrompt) appendParts.push(args.appendSystemPrompt);
  if (args.taskFile) {
    try {
      appendParts.push(readTaskFilePrompt(cwd, args.taskFile));
    } catch (error) {
      // allow-fallback: terminal failure — task file read failure exits process
      writeTerminalError(error);
      exitDuringStartup(1);
    }
  }
  // `--json-schema` is NOT prompt text. It is routed as the session's structured
  // `responseFormat` (see `json-schema-response-format.ts`); the provider layer owns capability
  // selection, fallback and validation, so no CLI-authored instruction is appended here.
  return appendParts.length > 0 ? appendParts.join('\n\n') : undefined;
}
