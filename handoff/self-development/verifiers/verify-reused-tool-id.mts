import { strict as assert } from 'node:assert';

import { buildResult } from '../../../packages/agent-framework/src/interactive/interactive-session-execution.ts';
import { GoalController } from '../../../packages/agent-framework/src/goal/goal-controller.ts';

const history = [
  { role: 'assistant', content: null, toolCalls: [{ id: 'same', type: 'function', function: { name: 'Read', arguments: '{}' } }] },
  { role: 'tool', content: 'ok', toolCallId: 'same', metadata: { success: true } },
  { role: 'assistant', content: null, toolCalls: [{ id: 'same', type: 'function', function: { name: 'report_goal_status', arguments: '{"status":"satisfied","reason":"done"}' } }] },
  { role: 'tool', content: 'denied', toolCallId: 'same', metadata: { success: false, notDispatched: true } },
];
const result = buildResult('done', history as never, [], 0, { maxTokens: 1000, usedTokens: 100, usedPercentage: 10, remainingPercentage: 90 });
const controller = new GoalController({ now: () => '2026-12-22T00:00:00Z', createId: () => 'goal' });
controller.start('fix issue', { maxIterations: 1 });
const decision = controller.onTurnComplete(result);
assert.equal(result.toolSummaries[1]?.name, 'report_goal_status');
assert.equal(result.toolSummaries[1]?.outcome, 'not-executed');
assert.equal(decision.action, 'stop');
assert.equal(decision.reason, 'max-iterations');
console.log(JSON.stringify({ summaries: result.toolSummaries, decision, passed: true }));
