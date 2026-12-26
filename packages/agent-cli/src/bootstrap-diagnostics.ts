import { setGlobalLoggerSink } from '@robota-sdk/agent-core';

import { writeDiagnosticLine } from './terminal-output/for-person.js';

/**
 * The runtime's diagnostics have a destination in this product.
 *
 * `agent-core` defaults to a silent sink, so without one installed here every diagnostic a library
 * emits goes nowhere, and the user never learns what it warned about.
 *
 * STDERR, not stdout: the TUI owns stdout, and this process already writes its own errors to stderr.
 * The global level defaults to `warn`, so this carries warnings and errors and stays out of the way
 * of normal output.
 *
 * `writeLine` is the console, for the sake of the terminal interface. A mode without one can give
 * another way to stderr: in Bun the console goes around `process.stderr`, and a `write` put there does
 * not hear of it.
 */
export function installCliDiagnostics(
  cliName: string,
  writeLine: (line: string) => void = writeDiagnosticLine,
): void {
  const writeDiagnostic = (args: unknown[]): void =>
    writeLine(`[${cliName}] ${formatDiagnostic(args)}`);
  setGlobalLoggerSink({
    debug: () => {},
    info: () => {},
    log: () => {},
    group: () => {},
    groupEnd: () => {},
    warn: (...args) => writeDiagnostic(args),
    error: (...args) => writeDiagnostic(args),
  });
}

function formatDiagnostic(args: unknown[]): string {
  return args
    .map(formatArg)
    .filter((text) => text.length > 0)
    .join(' ');
}

/** The logger passes structured context as a trailing object; `String()` would print `[object Object]`. */
function formatArg(arg: unknown): string {
  if (arg instanceof Error) return arg.stack ?? arg.message;
  if (typeof arg !== 'object' || arg === null) return String(arg);
  const entries = Object.entries(arg);
  if (entries.length === 0) return '';
  return entries.map(([key, value]) => `${key}=${formatValue(value)}`).join(' ');
}

/** Never throws: a diagnostic that cannot be printed must not become a new failure. */
function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack ?? value.message;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    // allow-fallback: circular or BigInt values have no JSON form; their string form still says something
    return String(value);
  }
}
