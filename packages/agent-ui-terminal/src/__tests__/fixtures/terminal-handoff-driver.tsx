/**
 * Fixture: real-terminal handoff under a PTY.
 *
 * Renders a real Ink app that takes raw mode (useInput) BELOW a suspend gate — exactly like the real
 * App — and uses the real `TerminalHandoffController` + `useTerminalHandoffSuspension`. It performs an
 * actual handoff: `runWithTerminal` spawns a child that reads ONE line from the inherited terminal and
 * echoes it. If Ink released raw mode on suspend, the child receives the driver's keystrokes; after
 * the child exits, `runWithTerminal` must RETURN and the App must resume.
 *
 * Driven by `terminal-handoff-pty-e2e.test.ts`. Markers the harness keys off: `@@READY@@`,
 * `@@HANDOFF_STARTED@@`, `CHILD_GOT:[...]`, `@@RESUMED exit=N@@`. Each `@@` marker is also recorded as
 * an event (`pty/fixture-event-log.ts`), with `CHILD_SPAWNED` and `CHILD_EXITED <code>` from the parent,
 * which is what the test waits on, and with the line the child read, recorded by the child. A JSON result
 * is written to argv[0].
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

import { Box, Text, render, useInput } from 'ink';
import React, { useEffect } from 'react';

import { useTerminalHandoffSuspension } from '../../hooks/useTerminalHandoffSuspension.js';
import { TerminalHandoffController } from '../../terminal-handoff-controller.js';
import { fixtureEventsPath, recordFixtureEvent } from '../pty/fixture-event-log.js';
import { FIXTURE_EVENTS_ENV, readOneLineScript } from './read-one-line-script.js';

const OUTPUT_PATH = process.argv[2];
const controller = new TerminalHandoffController();

/** Input-bearing subtree: useInput lives BELOW the suspend gate, so it unmounts (Ink releases raw
 *  mode) while suspended — mirrors the real App. */
function InputCapture(): React.ReactElement {
  useInput(() => {});
  return <Text>READY</Text>;
}

let mounted!: () => void;
/** Settles once the App has registered its suspend hooks. */
const ready = new Promise<void>((resolve) => (mounted = resolve));

function HandoffApp(): React.ReactElement {
  const suspended = useTerminalHandoffSuspension(controller);
  // Declared after the hook, so its registration has run.
  useEffect(() => mounted(), []);
  if (suspended) return <Box />;
  return (
    <Box>
      <InputCapture />
    </Box>
  );
}

function marker(line: string): void {
  recordFixtureEvent(OUTPUT_PATH, line);
  process.stdout.write(`\r\n@@${line}@@\r\n`);
}

function writeResult(result: Record<string, string | number | boolean>): void {
  if (OUTPUT_PATH) writeFileSync(OUTPUT_PATH, JSON.stringify(result), 'utf8');
}

async function main(): Promise<void> {
  const instance = render(<HandoffApp />);
  controller.setInkInstance(instance);

  await ready;
  const canHandoff = controller.canHandoffTerminal;
  marker(`READY canHandoff=${canHandoff}`);

  const exitCode = await controller.runWithTerminal(async () => {
    marker('HANDOFF_STARTED');
    return await new Promise<number>((resolve) => {
      const child = spawn(process.execPath, ['-e', readOneLineScript('CHILD_GOT')], {
        stdio: 'inherit',
        env: { ...process.env, [FIXTURE_EVENTS_ENV]: fixtureEventsPath(OUTPUT_PATH) },
      });
      child.on('spawn', () => recordFixtureEvent(OUTPUT_PATH, 'CHILD_SPAWNED'));
      child.on('exit', (code) => {
        recordFixtureEvent(OUTPUT_PATH, `CHILD_EXITED ${code}`);
        resolve(code ?? 0);
      });
    });
  });

  // If runWithTerminal returned, the App resumed (finally → resume ran). Confirm with a marker.
  marker(`AFTER_HANDOFF exit=${exitCode}`);
  instance.unmount();
  await instance.waitUntilExit();
  marker(`RESUMED exit=${exitCode}`);

  writeResult({ canHandoff, exitCode, returned: true });
  // Ends once the terminal has taken everything written to it.
  process.stdout.write('', () => process.exit(0));
}

process.on('uncaughtException', (error) => {
  writeResult({ error: String(error), returned: false });
  process.stdout.write(`\r\n@@ERROR ${String(error)}@@\r\n`);
  process.exit(1);
});

void main().catch((error) => {
  writeResult({ error: String(error), returned: false });
  process.stdout.write(`\r\n@@ERROR ${String(error)}@@\r\n`);
  process.exit(1);
});
