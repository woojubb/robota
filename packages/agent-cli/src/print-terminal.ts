/**
 * ITerminalOutput implementation for print mode (-p).
 *
 * What it writes is for a person, but for `write`, which a command gives the JSON it was asked for.
 * The answer of a print run does not pass here: `modes/print-mode.ts` hands it to one of the two writers.
 * The readline-based prompt and select are only invoked if the agent triggers a permission-gated tool,
 * which is rare in one-shot print mode but must still work correctly.
 */

import { askOnTerminal, writeErrorLine, writeText } from './terminal-output/for-person.js';
import { writeForProgram } from './terminal-output/for-program.js';

import type { ITerminalOutput, ISpinner } from '@robota-sdk/agent-core';

export class PrintTerminal implements ITerminalOutput {
  write(text: string): void {
    writeForProgram('json-result', text);
  }
  writeLine(text: string): void {
    writeText(`${text}\n`);
  }
  writeMarkdown(md: string): void {
    writeText(md);
  }
  writeError(text: string): void {
    writeErrorLine(text);
  }
  prompt(question: string): Promise<string> {
    return askOnTerminal(question, { plain: true, unanswered: 'Nothing was chosen.' });
  }
  async select(options: string[], initialIndex = 0): Promise<number> {
    for (let i = 0; i < options.length; i++) {
      const marker = i === initialIndex ? '>' : ' ';
      writeText(`  ${marker} ${i + 1}) ${options[i]}\n`);
    }
    const answer = await this.prompt(
      `  Choose [1-${options.length}] (default: ${options[initialIndex]}): `,
    );
    const trimmed = answer.trim().toLowerCase();
    if (trimmed === '') return initialIndex;
    const num = parseInt(trimmed, 10);
    if (!isNaN(num) && num >= 1 && num <= options.length) return num - 1;
    return initialIndex;
  }
  spinner(_message: string): ISpinner {
    return { stop(): void {}, update(): void {} };
  }
}
