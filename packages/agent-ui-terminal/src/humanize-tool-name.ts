/**
 * Turn a provider-safe projected tool id into the natural command name for display.
 *
 * Slash commands invoked by the model are projected to provider-safe tool ids prefixed with
 * the host-selected prefix (or the neutral default), optionally suffixed with a `_<8 hex>` hash when
 * the name would otherwise exceed the provider length limit (see model-command-tool-projection.ts).
 * For display we recover the command name: strip the prefix and a trailing projection hash. Tool
 * names that are not command projections (e.g. `Shell`, `Read`) are returned unchanged.
 *
 * ## This is where a tool label is made safe, not at each render site
 *
 * A tool name and its first argument come from the model, from an MCP server's manifest, or from a
 * plugin — all untrusted — and they are put on the terminal as text. Several render sites show
 * them: both branches of `MessageList` that name a tool, `StreamingIndicator`, and the label
 * `tool-summary-status` composes for the history view. Sanitizing at each of them would leave every
 * new one to remember it.
 *
 * So "make this displayable" and "make this safe to display" are one step here: a render site
 * cannot get the display name of a projected command without going through the function that
 * sanitizes it.
 */
import { MODEL_COMMAND_TOOL_PREFIX } from '@robota-sdk/agent-framework';

import { sanitizeTerminalText } from './sanitize-terminal-text.js';

/** A trailing `_<8 lowercase hex>` projection hash appended to over-long command tool names. */
const PROJECTION_HASH_SUFFIX = /_[0-9a-f]{8}$/;

export function humanizeToolName(
  toolName: string,
  prefix: string = MODEL_COMMAND_TOOL_PREFIX,
): string {
  if (!toolName.startsWith(prefix)) return sanitizeTerminalText(toolName);
  const body = toolName.slice(prefix.length);
  const withoutHash = body.replace(PROJECTION_HASH_SUFFIX, '');
  return sanitizeTerminalText(withoutHash.length > 0 ? withoutHash : toolName);
}

/**
 * The first argument of a tool call, as display text.
 *
 * A separate function rather than a bare `sanitizeTerminalText` at the two sites that show it: the
 * argument is the other half of a tool label, it is equally untrusted — a path, a shell command, a
 * URL the model chose — and pairing it with {@link humanizeToolName} is what makes the boundary
 * findable. A render site that reaches for one naturally reaches for the other.
 */
export function humanizeToolArgument(firstArg: string | undefined): string {
  return firstArg === undefined ? '' : sanitizeTerminalText(firstArg);
}
