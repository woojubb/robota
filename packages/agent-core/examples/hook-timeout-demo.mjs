#!/usr/bin/env node
/**
 * User Execution Test Scenario
 *
 * Demonstrates that:
 *   1. A hook with explicit timeout: 1 times out when its command never ends
 *   2. A hook with explicit timeout: 300 is left to finish when its command takes 2s
 *   3. The default timeout is 600s (verified by reading the constant)
 *
 * Usage: node packages/agent-core/examples/hook-timeout-demo.mjs
 */

import { readFileSync } from 'node:fs';
import { runHooks } from '@robota-sdk/agent-core';
import { CommandExecutor, HttpExecutor } from '@robota-sdk/agent-core/node';

const executors = [new CommandExecutor(), new HttpExecutor()];

const EXECUTOR_SRC = new URL('../src/hooks/executors/command-executor.ts', import.meta.url);

const PASS = 'YES ✓';
const FAIL = 'NO ✗';

let allPassed = true;

function check(label, condition) {
  const result = condition ? PASS : FAIL;
  if (!condition) allPassed = false;
  console.log(`  ${label}: ${result}`);
}

// ── Part 0: verify DEFAULT_TIMEOUT_SECONDS = 600 in source ───────────────────
console.log('\n=== Part 0: DEFAULT_TIMEOUT_SECONDS = 600 in source ===\n');

const src = readFileSync(EXECUTOR_SRC, 'utf8');
const match = src.match(/DEFAULT_TIMEOUT_SECONDS\s*=\s*(\d+)/);
const defaultTimeout = match ? Number(match[1]) : null;

console.log(`  command-executor.ts DEFAULT_TIMEOUT_SECONDS = ${defaultTimeout}`);
check('DEFAULT_TIMEOUT_SECONDS === 600', defaultTimeout === 600);

// ── Part 1: timeout: 1 → command that never ends times out ───────────────────
console.log('\n=== Part 1: timeout:1 + endless command → hook times out ===\n');

const hooksTimedOut = {
  PreToolUse: [
    {
      matcher: '',
      hooks: [
        {
          type: 'command',
          // It writes so that it ends with this script, when nothing reads its output any more.
          command: `node -e "setInterval(() => process.stdout.write('.'), 1000)"`,
          timeout: 1,
        },
      ],
    },
  ],
};

const s1result = await runHooks(
  hooksTimedOut,
  'PreToolUse',
  {
    session_id: 'demo',
    cwd: process.cwd(),
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'echo hello' },
  },
  executors,
);

console.log('  runHooks result:', JSON.stringify(s1result, null, 2));
check('blocked === false (timeout diagnostic is not an explicit deny)', s1result.blocked === false);
check(
  'timeout diagnostic is present',
  s1result.errors?.some((error) => error.kind === 'timeout'),
);

// ── Part 2: timeout: 300 → command taking 2s succeeds ────────────────────────
console.log('\n=== Part 2: timeout:300 + 2s command → hook succeeds ===\n');

const hooksOk = {
  PreToolUse: [
    {
      matcher: '',
      hooks: [
        {
          type: 'command',
          command: `node -e "setTimeout(() => console.log('hook completed'), 2000)"`,
          timeout: 300,
        },
      ],
    },
  ],
};

const s2result = await runHooks(
  hooksOk,
  'PreToolUse',
  {
    session_id: 'demo',
    cwd: process.cwd(),
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'echo hello' },
  },
  executors,
);

console.log('  runHooks result:', JSON.stringify(s2result, null, 2));
check('blocked === false', s2result.blocked === false);
check('stdout contains "hook completed"', s2result.stdout.includes('hook completed'));
check('no diagnostic is present', s2result.errors === undefined);

// ── Summary ───────────────────────────────────────────────────────────────────
console.log();
if (allPassed) {
  console.log('PASS — timeout behavior is correctly implemented.');
  process.exit(0);
} else {
  console.log('FAIL — one or more checks did not pass.');
  process.exit(1);
}
