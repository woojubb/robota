/**
 * How a worker fixture and its test keep in step. The fixture announces a step as a `tool_start` under
 * a reserved tool name, which the runner hands to the job's `emit` in the order it was sent
 * (`../fixture-steps.ts` reads them there); the test opens a gate by creating its file.
 */
import { existsSync } from 'node:fs';

const STEP_TOOL = 'fixture-step';
const GATE_POLL_MS = 10;
/** The process's own way out, whatever a fixture puts in its place. */
const exit = process.exit.bind(process);

export function announce(step) {
  process.send({ type: 'tool_start', toolName: STEP_TOOL, toolArgs: { step } });
}

/** Resolves once the test has opened the gate at `path`; with the test gone, nobody will. */
export async function gate(path) {
  while (!existsSync(path)) {
    if (!process.connected) exit();
    await new Promise((resolve) => setTimeout(resolve, GATE_POLL_MS));
  }
}
