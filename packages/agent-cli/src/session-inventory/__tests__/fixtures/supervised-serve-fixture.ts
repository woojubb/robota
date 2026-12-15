import { createTestProductRuntime } from '../../../__tests__/helpers/product-runtime.js';
import { createServeSessionDirectory } from '@robota-sdk/agent-framework';
import { createUserSessionStore } from '@robota-sdk/agent-framework/node';

import { runServeMode, type IServeModeOptions } from '../../../modes/serve-mode.js';
import { parseCliArgs } from '../../../utils/cli-args.js';
import { readSupervisedTransportToken } from '@robota-sdk/agent-local-host';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { IAIProvider } from '@robota-sdk/agent-core';

const testHost = createTestFrameworkHost();

const id = process.argv[process.argv.indexOf('--supervised-session-id') + 1];
const nameArg = process.argv.find((arg) => arg.startsWith('--name='));
const supervisedRoot = process.env['PRODUCT_TEST_SUPERVISED_ROOT'];
// Given, the runtime saves its sessions there and offers them, as `test-product daemon start` does.
const sessionsDirectory = process.env['PRODUCT_TEST_SESSIONS_DIR'];
if (!id || !supervisedRoot) throw new Error('supervised test fixture requires an id and private root');
// As the real runtime does at startup: the token a daemon's launcher wrote to its pipe.
const pipedToken = process.argv.includes('--supervised-transport-token-fd')
  ? readSupervisedTransportToken()
  : undefined;
if (process.env['PRODUCT_TEST_LATE_STDERR'] === '1' && process.platform !== 'win32') {
  process.on('SIGUSR2', () => { process.stderr.write('late fixture stderr\n'); });
}

const provider: IAIProvider = {
  name: 'supervised-test',
  version: '1',
  chat: async () => { throw new Error('fixture never calls a model'); },
  generateResponse: async () => { throw new Error('fixture never calls a model'); },
  supportsTools: () => false,
  validateConfig: () => true,
};

const never = new Promise<never>(() => undefined);
const options = {
  host: testHost,
  productRuntime: createTestProductRuntime('test-product', { PRODUCT_USER_STATE_DIR: supervisedRoot }),
  cwd: process.cwd(),
  supervisedRoot,
  args: parseCliArgs([
    '--serve', '--supervised-session-id', id,
    ...(sessionsDirectory === undefined ? ['--no-session-persistence'] : []),
    ...(nameArg === undefined ? [] : [nameArg]),
    ...(process.argv.includes('--supervised-external-event-grants')
      ? ['--supervised-external-event-grants'] : []),
    ...process.argv.filter((arg) => arg.startsWith('--external-event-')),
    ...(pipedToken === undefined ? [] : ['--supervised-transport-token-fd']),
    ...(process.argv.includes('--daemon') ? ['--daemon'] : []),
    ...(process.env['PRODUCT_TEST_PERMISSION_MODE'] === undefined
      ? [] : ['--permission-mode', process.env['PRODUCT_TEST_PERMISSION_MODE']]),
  ]),
  providerOptions: { provider },
  sessionStore:
    sessionsDirectory === undefined
      ? {}
      : createUserSessionStore(sessionsDirectory, { sealing: 'plain' }),
  ...(sessionsDirectory === undefined ? {} : { sessionDirectory: createServeSessionDirectory() }),
  backgroundTaskRunners: [],
  subagentRunnerFactory: () => { throw new Error('fixture never starts a subagent'); },
  commandModules: [],
  commandHostAdapters: {},
  transportRegistry: {
    register: () => undefined,
    startAll: async () => undefined,
    stopAll: async () => ({ success: true, destroyed: 0, errors: [] }),
    waitForCompletion: () => never,
    waitForFailure: () => never,
  },
  model: 'fixture-model',
  preset: {},
  // Stands in for the bound transport: the URL carries the token the launcher handed over, from its
  // pipe or its environment. A piped token also reports which token names this process's environment
  // carries, which must be none. `PRODUCT_TEST_NO_WS_URL` stands in for a disabled ws transport.
  getMonitorWsUrl: () => process.env['PRODUCT_TEST_NO_WS_URL'] === undefined
    ? pipedToken === undefined
      ? `ws://127.0.0.1:9?token=${process.env['PRODUCT_WS_TOKEN'] ?? ''}`
      : `ws://127.0.0.1:9?token=${pipedToken}&env=${
        Object.keys(process.env).filter((name) => /WS_TOKEN/iu.test(name)).join(',')}`
    : undefined,
} as unknown as IServeModeOptions;

await runServeMode(options);
