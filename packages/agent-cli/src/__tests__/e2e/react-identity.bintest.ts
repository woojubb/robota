import { createServer } from 'node:http';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { createBuiltInBinaryEnvironment } from '../helpers/product-runtime.js';
import {
  approveTestWorkspaceCommand,
  stopTestWorkspaceBroker,
} from '../helpers/approve-test-workspace.js';
import { TestTerminal } from '../helpers/terminal.js';

/**
 * Installs the packed CLI as a user does, from the npm registry, so its answer is about what the
 * registry serves today and not only about this source. No job runs it; run it on a built CLI, by hand,
 * when the React of the CLI or of its terminal UI changes: `test:bin react-identity`.
 */
it.for(['19.2.7', '19.3.1'])(
  'starts an installed interactive CLI alongside a web UI using React %s',
  // Packs the CLI and installs it from the registry twice before it starts it.
  { timeout: 240_000 },
  async (reactVersion, { signal }) => {
    const temp = mkdtempSync(join(tmpdir(), 'robota-react-consumer-'));
    const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const candidate = join(temp, 'candidate');
    const consumer = join(temp, 'consumer');
    const home = join(temp, 'home');
    const workspace = join(temp, 'workspace');
    const server = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          'data: {"id":"test","object":"chat.completion.chunk","created":1,"model":"fixture-model","choices":[{"index":0,"delta":{"role":"assistant","content":"REACT_TEST_OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        );
      });
    });
    let terminal: TestTerminal | undefined;
    // A command still running when the test runs out ends with it.
    const run = promisify(execFile);
    try {
      for (const dir of [candidate, consumer, home, workspace]) mkdirSync(dir);
      const env = {
        ...createBuiltInBinaryEnvironment(home),
        HOME: home,
        USERPROFILE: home,
        TERM: 'xterm-256color',
        TEST_OPENAI_KEY: 'fixture-only',
      };
      cpSync(join(packageRoot, 'dist'), join(candidate, 'dist'), { recursive: true });
      cpSync(join(packageRoot, 'bin'), join(candidate, 'bin'), { recursive: true });
      const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
      manifest.version = '0.0.0-react-identity-test';
      writeFileSync(join(candidate, 'package.json'), JSON.stringify(manifest));
      const packed = (
        await run(
          'npm',
          ['pack', candidate, '--pack-destination', temp, '--ignore-scripts', '--silent'],
          { env, signal },
        )
      ).stdout.trim();
      writeFileSync(
        join(consumer, 'package.json'),
        JSON.stringify({
          private: true,
          dependencies: {
            '@robota-sdk/agent-cli': `file:${join(temp, packed)}`,
            '@robota-sdk/agent-ui-web': '3.0.2',
            react: reactVersion,
            'react-dom': reactVersion,
          },
        }),
      );
      await run('npm', ['install', '--no-audit', '--no-fund'], { env, cwd: consumer, signal });
      await run('npm', ['ci', '--no-audit', '--no-fund'], { env, cwd: consumer, signal });
      const cliRequire = createRequire(
        join(consumer, 'node_modules/@robota-sdk/agent-cli/package.json'),
      );
      const inkRequire = createRequire(cliRequire.resolve('ink'));
      expect(cliRequire('react') === inkRequire('react')).toBe(true);
      const webRequire = createRequire(join(consumer, 'package.json'));
      const react = webRequire('react');
      const { CenteredChrome, ProductIdentityProvider } = webRequire('@robota-sdk/agent-ui-web');
      const { renderToStaticMarkup } = webRequire('react-dom/server');
      const identity = {
        identity: { displayName: 'Test Product', cliName: 'test-product' },
        storage: { browserNamespace: 'test-product' },
      };
      expect(
        renderToStaticMarkup(
          react.createElement(
            ProductIdentityProvider,
            { value: identity },
            react.createElement(CenteredChrome, { tone: 'muted' }, 'WEB_OK'),
          ),
        ),
      ).toContain('WEB_OK');
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (address === null || typeof address === 'string')
        throw new Error('fixture server did not start');
      const cli = join(consumer, 'node_modules/@robota-sdk/agent-cli/bin/agent.cjs');
      execFileSync('git', ['init', '--quiet'], { cwd: workspace, env });
      const trust = await approveTestWorkspaceCommand(process.execPath, workspace, env, [cli]);
      expect(trust.status, trust.stdout).toBe(0);
      await run(
        process.execPath,
        [
          cli,
          '--configure-provider',
          'openai',
          '--type',
          'openai',
          '--model',
          'fixture-model',
          '--base-url',
          `http://127.0.0.1:${address.port}/v1`,
          '--api-key-env',
          'TEST_OPENAI_KEY',
          '--set-current',
          '--disable-update-check',
        ],
        { cwd: workspace, env, signal },
      );
      terminal = new TestTerminal(
        process.execPath,
        [cli, '--disable-update-check'],
        env,
        workspace,
      );
      // A first start asks once whether to add web search, which this model does not have built in.
      await terminal.waitFor(/Enter to skip/);
      terminal.pty.write('\r');
      await terminal.waitFor(/Type a message or \/help/);
      await terminal.type('Reply with the fixture marker');
      await terminal.waitFor(/REACT_TEST_OK/);
      await terminal.type('/help');
      await terminal.waitFor(/Commands|Available commands/i);
    } finally {
      if (terminal?.exited === undefined) terminal?.pty.kill();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await stopTestWorkspaceBroker(join(home, '.robota'));
      rmSync(temp, { recursive: true, force: true });
    }
  },
);
