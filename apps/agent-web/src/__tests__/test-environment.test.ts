/** @jest-environment node */
import { homedir } from 'node:os';

it('runs without the vendor and product settings of the launching shell, in the home of the run', () => {
  const leaked = Object.keys(process.env).filter((name) => /^(ANTHROPIC|PRODUCT)_/u.test(name));

  expect(leaked).toEqual([]);
  expect(process.env.AGENT_TEST_HOME).toBeTruthy();
  expect(homedir()).toBe(process.env.AGENT_TEST_HOME);
});
