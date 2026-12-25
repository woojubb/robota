// A header helper for tests. The first argument picks the behaviour.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';

const mode = process.argv[2] ?? 'ok';

if (mode === 'ok') {
  // Counts its runs in its cwd, so a test can tell a cached header from a fresh one.
  let count = 1;
  try {
    count = Number(readFileSync('runs', 'utf8')) + 1;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  writeFileSync('runs', String(count));
  process.stderr.write('stderr-secret-text\n');
  process.stdout.write(
    JSON.stringify({
      Authorization: `Bearer helper-run-${count}`,
      'X-Server': process.env.PRODUCT_MCP_SERVER_NAME ?? '',
    }) + '\n',
  );
} else if (mode === 'env') {
  process.stdout.write(
    JSON.stringify({
      'X-Env': Object.keys(process.env).sort().join(','),
      'X-Cwd': process.cwd(),
      'X-Url': process.env.PRODUCT_MCP_SERVER_URL ?? '',
    }),
  );
} else if (mode === 'fail') {
  process.stderr.write('stderr-secret-text\n');
  process.stdout.write('stdout-secret-text');
  process.exit(3);
} else if (mode === 'large') {
  process.stdout.write('x'.repeat(70 * 1024));
} else if (mode === 'hang' || mode === 'linger') {
  // Leaves a grandchild behind, to prove the whole tree is killed. Each of the two holds a connection
  // to the test for as long as it runs. One whose test is gone ends by itself.
  const port = process.argv[3];
  if (mode === 'hang') {
    spawn(process.execPath, [process.argv[1], 'linger', port], {
      stdio: 'ignore',
      windowsHide: true,
      // Windows ends an attached child together with the Node process that started it, so there only
      // a detached one shows that the tree was killed and not the helper alone.
      detached: process.platform === 'win32',
    });
  }
  connect(Number(port), '127.0.0.1')
    .on('error', () => undefined)
    .on('close', () => process.exit())
    .resume();
}
