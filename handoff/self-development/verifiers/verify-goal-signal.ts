import { scriptedSession } from '../../../packages/agent-framework/src/testing/index.ts';

interface Scenario {
  name: string;
  args: Record<string, unknown>;
  deniedTools?: string[];
  expected: { status: string; stopReason: string };
}

const scenarios: Scenario[] = [
  {
    name: 'invalid completion payload',
    args: { status: 'satisfied', reason: 42 },
    expected: { status: 'stopped', stopReason: 'max-iterations' },
  },
  {
    name: 'denied completion tool',
    args: { status: 'satisfied', reason: 'work verified' },
    deniedTools: ['report_goal_status'],
    expected: { status: 'stopped', stopReason: 'max-iterations' },
  },
  {
    name: 'executed valid completion',
    args: { status: 'satisfied', reason: 'work verified' },
    expected: { status: 'satisfied', stopReason: 'satisfied' },
  },
];

let failed = 0;
for (const scenario of scenarios) {
  const harness = scriptedSession({
    turns: [
      { toolCalls: [{ name: 'report_goal_status', args: scenario.args }] },
      { text: 'Done.' },
    ],
    ...(scenario.deniedTools ? { deniedTools: scenario.deniedTools } : {}),
  });
  try {
    const result = await harness.runGoal('Finish only after the tool acknowledges completion.', {
      maxIterations: 1,
    });
    const toolResult = harness.emittedEvents('tool_end').find(([state]) => state.toolName === 'report_goal_status')?.[0].result;
    const actual = { status: result.status, stopReason: result.stopReason, toolResult };
    const expectedToolSuccess = scenario.name === 'executed valid completion';
    const passed = actual.status === scenario.expected.status &&
      actual.stopReason === scenario.expected.stopReason && (toolResult === 'success') === expectedToolSuccess;
    process.stdout.write(`${JSON.stringify({ scenario: scenario.name, expected: scenario.expected, actual, passed })}\n`);
    if (!passed) failed += 1;
  } finally {
    await harness.dispose();
  }
}
process.exitCode = failed > 0 ? 1 : 0;
