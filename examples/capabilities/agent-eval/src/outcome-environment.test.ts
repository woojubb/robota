import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { test } from 'node:test';

test('runs without the vendor and product settings of the launching shell, in the home of the run', () => {
  const leaked = Object.keys(process.env).filter((name) => /^(ANTHROPIC|PRODUCT)_/u.test(name));

  assert.deepEqual(leaked, []);
  assert.ok(process.env.AGENT_TEST_HOME);
  assert.equal(homedir(), process.env.AGENT_TEST_HOME);
});
