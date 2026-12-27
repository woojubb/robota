import { exitDuringStartup } from '../modes/unread-pipe.js';
import type { ICliRuntimeContext } from '../product/runtime-context.js';
import { SettingsParseError } from '@robota-sdk/agent-framework';
import { readSettings } from '@robota-sdk/agent-framework/node';
import { productUserSettingsPath } from '../product/user-settings.js';
import { writeErrorLine } from '../terminal-output/for-person.js';

import type { TSettingsData } from '@robota-sdk/agent-framework';

/**
 * Read the user settings, presenting an unreadable file rather than throwing it at the user.
 *
 * `readSettings` throws `SettingsParseError` for a file that EXISTS and does not parse —
 * deliberately, because an existing settings file that fails to parse is an error
 * condition and never silently equated with a missing one.
 *
 * This is its presentation for a stray trailing comma in the settings file: the error's own
 * message, followed by the product command to run next, which the library that raises the error
 * cannot name.
 *
 * > `Settings file <path> contains invalid JSON: <reason>. Fix or delete the file. Run ${runtime.vocabulary.cliName} doctor
 * > for diagnostics.`
 *
 * It names the file and the remedy, which is the whole point of having a typed error.
 *
 * **Narrowed to `SettingsParseError` on purpose.** A broad catch would end the process for every
 * unrelated defect with advice meant for a file that does not parse, and it still passes a test
 * asserting only the happy refusal.
 *
 * It lives here rather than at the call site because the presentation of a read failure belongs
 * beside the read rather than in the shell that happens to call it.
 */
export function readUserSettingsOrExit(runtime: ICliRuntimeContext): TSettingsData {
  try {
    return readSettings(productUserSettingsPath(runtime));
  } catch (error) {
    if (!(error instanceof SettingsParseError)) throw error;
    // allow-fallback: an unreadable settings file is terminal — surface the file and the remedy, exit
    writeErrorLine(`${error.message} Run ${runtime.vocabulary.cliName} doctor for diagnostics.`);
    exitDuringStartup(1);
  }
}
