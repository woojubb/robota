import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '../../../packages/agent-core/src/testing/index.ts';
import { startCli } from '../../../packages/agent-cli/src/cli.ts';
import { createTestProductRuntime } from '../../../packages/agent-cli/src/__tests__/helpers/product-runtime.ts';
import { createTrustedWorkspaceProjectAccess } from '../../../packages/agent-cli/src/__tests__/helpers/trusted-workspace-project-access.ts';

const scenario = process.argv[2];
if (!['invalid', 'denied', 'valid'].includes(scenario ?? '')) {
  throw new Error('Expected invalid, denied, or valid.');
}
const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'robota-goal-cli-')));
const project = join(workspace, 'project');
const home = join(workspace, 'home');
mkdirSync(join(project, '.test-product'), { recursive: true });
mkdirSync(home, { recursive: true });
writeFileSync(join(project, '.test-product', 'settings.json'), JSON.stringify({
  currentProvider: 'scripted',
  providers: { scripted: { type: 'scripted', model: 'scripted-model' } },
}));
const args = scenario === 'invalid'
  ? { status: 'satisfied', reason: 42 }
  : { status: 'satisfied', reason: 'work verified' };
const scripted = createScriptedProvider([
  { toolCalls: [{ name: 'report_goal_status', args }] },
  { text: 'Done.' },
]);
const providerDefinitions = [{
  type: 'scripted',
  defaults: { model: 'scripted-model' },
  requiresApiKey: false,
  createProvider: () => scripted.provider,
}];
const runtime = createTestProductRuntime('test-product', { HOME: home });
const access = await createTrustedWorkspaceProjectAccess(project, runtime);
const originalArgv = process.argv;
const originalCwd = process.cwd;
const originalExit = process.exit;
const originalStdoutWrite = process.stdout.write;
const originalStderrWrite = process.stderr.write;
const stdout: string[] = [];
const stderr: string[] = [];
let exitCode = -1;
try {
  process.argv = ['node', 'test-product', '--goal', 'Complete only after acknowledged work', '--goal-max-iterations', '1', '--no-session-persistence', ...(scenario === 'denied' ? ['--denied-tools', 'report_goal_status'] : [])];
  process.cwd = () => project;
  process.exit = ((code?: number) => { throw new Error(`process.exit:${code ?? 0}`); }) as typeof process.exit;
  process.stdout.write = ((chunk: unknown) => { stdout.push(String(chunk)); return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
  try {
    await startCli({ productRuntime: runtime, providerDefinitions, projectAccess: access });
    throw new Error('startCli returned without process.exit');
  } catch (error) {
    const match = /^process\.exit:(\d+)$/.exec(error instanceof Error ? error.message : String(error));
    if (!match) throw error;
    exitCode = Number(match[1]);
  }
} finally {
  process.argv = originalArgv;
  process.cwd = originalCwd;
  process.exit = originalExit;
  process.stdout.write = originalStdoutWrite;
  process.stderr.write = originalStderrWrite;
  rmSync(workspace, { recursive: true, force: true });
}
const expectedExitCode = scenario === 'valid' ? 0 : 2;
const actualStdout = stdout.join('');
const actualStderr = stderr.join('');
const passed = exitCode === expectedExitCode &&
  (scenario === 'valid' ? actualStdout.includes('Goal satisfied') : !actualStdout.includes('Goal satisfied'));
originalStdoutWrite.call(process.stdout, `${JSON.stringify({scenario, expectedExitCode, exitCode, passed, stdout: actualStdout.slice(-220), stderr: actualStderr.slice(-220)})}\n`);
process.exitCode = passed ? 0 : 1;
